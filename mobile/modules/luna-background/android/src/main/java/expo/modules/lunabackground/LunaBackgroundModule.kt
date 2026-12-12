package expo.modules.lunabackground

import android.content.Context
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class LunaBackgroundModule : Module() {
  private var wakeWordManager: WakeWordManager? = null

  private val reactContext: Context
    get() = appContext.reactContext ?: throw IllegalStateException("React context unavailable")

  fun emitJsEvent(eventName: String, payload: Map<String, Any?>) {
    sendEvent(eventName, payload)
  }

  override fun definition() = ModuleDefinition {
    Name("LunaBackground")

    Events(
      "onBackgroundStateChanged",
      "onWakeWordDetected",
      "onBackgroundSpeechRequest",
      "onBackgroundTaskTriggered",
      "onBackgroundHealthChanged",
      "onPermissionError",
    )

    OnCreate {
      NativeEventBridge.attachModule(this@LunaBackgroundModule)
    }

    OnDestroy {
      NativeEventBridge.detachModule(this@LunaBackgroundModule)
      wakeWordManager?.close()
      wakeWordManager = null
    }

    AsyncFunction("getBackgroundStatus") {
      val ctx = reactContext
      val mgr = wakeWordManager ?: WakeWordManager(ctx).also { wakeWordManager = it }
      BackgroundHealthMonitor.collectReport(ctx, mgr)
    }

    AsyncFunction("updateConfiguration") { params: Map<String, Any?> ->
      val ctx = reactContext
      val current = ServiceStateManager.loadConfig(ctx)
      val next = current.copy(
        heyLunaEnabled = (params["heyLunaEnabled"] as? Boolean) ?: current.heyLunaEnabled,
        backgroundListeningEnabled = (params["backgroundListeningEnabled"] as? Boolean)
          ?: current.backgroundListeningEnabled,
        proactiveSpokenRemindersEnabled = (params["proactiveSpokenRemindersEnabled"] as? Boolean)
          ?: current.proactiveSpokenRemindersEnabled,
        scheduledWorkflowsEnabled = (params["scheduledWorkflowsEnabled"] as? Boolean)
          ?: current.scheduledWorkflowsEnabled,
        sensitivity = (params["sensitivity"] as? Number)?.toFloat()?.coerceIn(0.15f, 0.95f)
          ?: current.sensitivity,
        conversationTimeoutSeconds = (params["conversationTimeoutSeconds"] as? Number)?.toInt()?.coerceIn(5, 30)
          ?: current.conversationTimeoutSeconds,
        activeUserId = (params["activeUserId"] as? String)?.takeIf { it.isNotBlank() }
          ?: current.activeUserId,
      )
      ServiceStateManager.saveConfig(ctx, next)
      BackgroundTaskScheduler.syncPeriodicWorker(ctx, next.scheduledWorkflowsEnabled)

      if (!next.backgroundListeningEnabled || !next.heyLunaEnabled) {
        LunaForegroundService.activeInstance?.getVoiceController()?.stopAll("config_disabled")
        LunaForegroundService.stopService(ctx)
      }

      val mgr = wakeWordManager ?: WakeWordManager(ctx).also { wakeWordManager = it }
      BackgroundHealthMonitor.collectReport(ctx, mgr)
    }

    AsyncFunction("startBackgroundListening") {
      val ctx = reactContext
      val cfg = ServiceStateManager.loadConfig(ctx)
      if (!cfg.backgroundListeningEnabled || !cfg.heyLunaEnabled) {
        return@AsyncFunction mapOf(
          "started" to false,
          "reason" to "Background listening and Hey LUNA must both be explicitly enabled.",
        )
      }
      if (!PermissionManager.hasMicrophonePermission(ctx)) {
        NativeEventBridge.emit(
          "onPermissionError",
          mapOf("permission" to "RECORD_AUDIO", "message" to "Microphone permission is required."),
          ctx,
        )
        return@AsyncFunction mapOf(
          "started" to false,
          "reason" to "Microphone permission not granted.",
        )
      }
      val ok = LunaForegroundService.startStandby(ctx)
      mapOf(
        "started" to ok,
        "reason" to if (ok) "Standby foreground service started." else "Unable to start service.",
      )
    }

    AsyncFunction("stopBackgroundListening") { reason: String? ->
      val ctx = reactContext
      val cfg = ServiceStateManager.loadConfig(ctx)
      ServiceStateManager.saveConfig(ctx, cfg.copy(backgroundListeningEnabled = false))
      LunaForegroundService.activeInstance?.getVoiceController()?.stopAll(reason ?: "user_stopped")
      LunaForegroundService.stopService(ctx)
      true
    }

    AsyncFunction("setConversationState") { stateWire: String, reason: String? ->
      val activeController = LunaForegroundService.activeInstance?.getVoiceController()
      if (activeController != null) {
        activeController.setConversationState(stateWire, reason)
      } else {
        val next = HandsFreeState.fromWire(stateWire)
        val ok = ServiceStateManager.stateMachine.transition(next, reason)
        if (ok) {
          NativeEventBridge.emit(
            "onBackgroundStateChanged",
            mapOf(
              "state" to ServiceStateManager.stateMachine.state.wireName,
              "serviceRunning" to ServiceStateManager.stateMachine.serviceRunning,
              "reason" to (reason ?: "js_state_sync"),
              "lastError" to ServiceStateManager.stateMachine.lastError,
              "timestampMs" to System.currentTimeMillis(),
            ),
            reactContext,
          )
        }
        ok
      }
    }

    AsyncFunction("triggerDiagnosticWakeTurn") {
      val ctx = reactContext
      val activeController = LunaForegroundService.activeInstance?.getVoiceController()
      if (activeController != null) {
        activeController.triggerWakeDetection(0.95f, isDiagnostic = true)
      } else {
        // Explicit diagnostic simulation from Settings when testing UI pipeline cleanly.
        NativeEventBridge.emit(
          "onWakeWordDetected",
          mapOf(
            "wakeWord" to "Hey LUNA",
            "confidence" to 0.95,
            "isDiagnostic" to true,
            "timestampMs" to System.currentTimeMillis(),
          ),
          ctx,
        )
        true
      }
    }

    AsyncFunction("scheduleBackgroundAlarm") { params: Map<String, Any?> ->
      val ctx = reactContext
      val id = (params["id"] as? String)?.takeIf { it.isNotBlank() }
        ?: "alarm-${System.currentTimeMillis()}"
      val kind = (params["kind"] as? String) ?: "reminder"
      val targetId = (params["targetId"] as? String) ?: ""
      val title = (params["title"] as? String) ?: "L.U.N.A. Reminder"
      val body = (params["body"] as? String) ?: "Tap to open L.U.N.A."
      val triggerAtMs = (params["triggerAtMs"] as? Number)?.toLong()
        ?: (System.currentTimeMillis() + 60_000L)
      val requiresNetwork = (params["requiresNetwork"] as? Boolean) ?: false

      BackgroundTaskScheduler.scheduleAlarmTask(
        context = ctx,
        id = id,
        kind = kind,
        targetId = targetId,
        title = title,
        body = body,
        triggerAtMs = triggerAtMs,
        requiresNetwork = requiresNetwork,
      )
    }

    AsyncFunction("cancelBackgroundAlarm") { id: String ->
      BackgroundTaskScheduler.cancelAlarmTask(reactContext, id)
    }

    AsyncFunction("enqueueImmediateSync") { reason: String?, requiresNetwork: Boolean? ->
      BackgroundTaskScheduler.triggerImmediateSync(
        context = reactContext,
        reason = reason ?: "manual_sync",
        requiresNetwork = requiresNetwork ?: false,
      )
      true
    }

    AsyncFunction("stopAllBackgroundActivity") { reason: String? ->
      val ctx = reactContext
      val cfg = ServiceStateManager.loadConfig(ctx)
      ServiceStateManager.saveConfig(
        ctx,
        cfg.copy(
          backgroundListeningEnabled = false,
          heyLunaEnabled = false,
          proactiveSpokenRemindersEnabled = false,
          scheduledWorkflowsEnabled = false,
        ),
      )
      LunaForegroundService.activeInstance?.getVoiceController()?.stopAll(reason ?: "emergency_stop")
      LunaForegroundService.stopService(ctx)
      BackgroundTaskScheduler.cancelAll(ctx)
      val mgr = wakeWordManager ?: WakeWordManager(ctx).also { wakeWordManager = it }
      BackgroundHealthMonitor.collectReport(ctx, mgr)
    }

    AsyncFunction("consumePendingTrigger") {
      ServiceStateManager.consumePendingTrigger(reactContext)
    }

    AsyncFunction("openBatteryOptimizationSettings") {
      BatteryOptimizationManager.openBatterySettings(reactContext)
    }

    AsyncFunction("openExactAlarmSettings") {
      PermissionManager.openExactAlarmSettings(reactContext)
    }

    AsyncFunction("openAppPermissionSettings") {
      PermissionManager.openAppSettings(reactContext)
    }
  }
}
