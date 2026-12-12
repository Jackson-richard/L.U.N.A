package expo.modules.lunabackground

import android.content.Context
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.os.Build
import android.os.Handler
import android.os.Looper

/**
 * Coordinates foreground wake-word standby, echo/self-trigger lockout while speaking,
 * Android audio focus handling, conversation timeouts, and hands-free turn lifecycles.
 */
class BackgroundVoiceController(
  private val context: Context,
  private val onStateNotificationUpdate: (HandsFreeState) -> Unit,
  private val onRequestServiceStop: () -> Unit,
) {
  private val mainHandler = Handler(Looper.getMainLooper())
  private val wakeWordManager = WakeWordManager(context)
  private var audioCaptureManager: AudioCaptureManager? = null
  private var audioFocusRequest: AudioFocusRequest? = null
  private var timeoutRunnable: Runnable? = null

  fun inspectWakeWordCapabilities(sensitivity: Float = 0.65f): WakeWordEngineInfo {
    return wakeWordManager.inspectCapabilities(sensitivity)
  }

  @Synchronized
  fun startStandby(config: BackgroundConfig): Boolean {
    if (!config.backgroundListeningEnabled || !config.heyLunaEnabled) {
      stopAll("background_disabled")
      return false
    }
    if (!PermissionManager.hasMicrophonePermission(context)) {
      ServiceStateManager.stateMachine.transition(HandsFreeState.ERROR, "Microphone permission not granted.")
      emitStateChange("permission_missing")
      onRequestServiceStop()
      return false
    }

    wakeWordManager.initializeSessions(config.sensitivity)
    ServiceStateManager.stateMachine.markServiceRunning(true)
    ServiceStateManager.stateMachine.transition(HandsFreeState.STANDBY)

    if (audioCaptureManager == null) {
      audioCaptureManager = AudioCaptureManager(
        context = context,
        onFrameReady = { pcm, count, rms ->
          handleAudioFrame(pcm, count, rms)
        },
        onPermissionLost = {
          mainHandler.post {
            NativeEventBridge.emit(
              "onPermissionError",
              mapOf("permission" to "RECORD_AUDIO", "message" to "Microphone permission revoked by system."),
              context,
            )
            stopAll("permission_revoked")
          }
        },
        onError = { errMsg ->
          mainHandler.post {
            ServiceStateManager.stateMachine.transition(HandsFreeState.ERROR, errMsg)
            emitStateChange("audio_error")
          }
        },
      )
    }

    val started = audioCaptureManager?.start() ?: false
    if (!started) {
      ServiceStateManager.stateMachine.markServiceRunning(false)
      emitStateChange("capture_start_failed")
      onRequestServiceStop()
      return false
    }

    audioCaptureManager?.setMutedForTurn(false)
    emitStateChange("standby_started")
    onStateNotificationUpdate(ServiceStateManager.stateMachine.state)
    return true
  }

  private fun handleAudioFrame(pcm: ShortArray, count: Int, rms: Float) {
    val cfg = ServiceStateManager.loadConfig(context)
    if (!cfg.backgroundListeningEnabled || !cfg.heyLunaEnabled) return

    val sm = ServiceStateManager.stateMachine
    // Echo / self-trigger lockout whenever not strictly in STANDBY
    if (sm.state != HandsFreeState.STANDBY) return

    val score = wakeWordManager.processAudioFrame(pcm, count, rms, cfg.sensitivity) ?: return
    val threshold = WakeWordDecisionEvaluator.sensitivityToThreshold(cfg.sensitivity)
    val blocked = PermissionManager.isMicrophoneSensorPrivacyBlocked(context) ||
      !PermissionManager.hasMicrophonePermission(context)

    if (WakeWordDecisionEvaluator.shouldTriggerActivation(score, threshold, sm, blocked)) {
      triggerWakeDetection(score, isDiagnostic = false)
    }
  }

  /**
   * Fires when real ONNX "Hey LUNA" inference detects activation (or explicit developer test trigger
   * when verifying hands-free pipeline on device without custom .onnx weights).
   */
  @Synchronized
  fun triggerWakeDetection(confidence: Float, isDiagnostic: Boolean): Boolean {
    val cfg = ServiceStateManager.loadConfig(context)
    val sm = ServiceStateManager.stateMachine
    val blocked = PermissionManager.isMicrophoneSensorPrivacyBlocked(context) ||
      !PermissionManager.hasMicrophonePermission(context)
    if (!sm.canProcessWakeWord(blocked)) {
      emitStateChange("wake_debounced")
      return false
    }

    audioCaptureManager?.setMutedForTurn(true)
    wakeWordManager.resetStreamState()
    ServiceStateManager.lastWakeConfidence = confidence
    sm.transition(HandsFreeState.WAKE_WORD_DETECTED)
    requestTransientAudioFocus()
    emitStateChange("wake_detected")
    onStateNotificationUpdate(sm.state)

    NativeEventBridge.emit(
      "onWakeWordDetected",
      mapOf(
        "wakeWord" to "Hey LUNA",
        "confidence" to confidence.toDouble(),
        "isDiagnostic" to isDiagnostic,
        "timestampMs" to System.currentTimeMillis(),
      ),
      context,
    )

    scheduleConversationTimeout(cfg.conversationTimeoutSeconds)
    return true
  }

  @Synchronized
  fun setConversationState(nextWire: String, reason: String? = null): Boolean {
    val next = HandsFreeState.fromWire(nextWire)
    val sm = ServiceStateManager.stateMachine
    if (!sm.transition(next, reason)) {
      return false
    }
    when (next) {
      HandsFreeState.LISTENING,
      HandsFreeState.THINKING,
      HandsFreeState.SPEAKING -> {
        audioCaptureManager?.setMutedForTurn(true)
        if (next == HandsFreeState.LISTENING) {
          val cfg = ServiceStateManager.loadConfig(context)
          scheduleConversationTimeout(cfg.conversationTimeoutSeconds)
        } else {
          cancelConversationTimeout()
        }
      }
      HandsFreeState.STANDBY -> {
        cancelConversationTimeout()
        abandonTransientAudioFocus()
        val cfg = ServiceStateManager.loadConfig(context)
        if (cfg.backgroundListeningEnabled && cfg.heyLunaEnabled) {
          wakeWordManager.resetStreamState()
          audioCaptureManager?.setMutedForTurn(false)
        }
      }
      HandsFreeState.PAUSED -> {
        cancelConversationTimeout()
        abandonTransientAudioFocus()
        audioCaptureManager?.setMutedForTurn(true)
      }
      HandsFreeState.DISABLED -> {
        cancelConversationTimeout()
        abandonTransientAudioFocus()
        stopCaptureInternal()
      }
      HandsFreeState.INTERRUPTED,
      HandsFreeState.ERROR -> {
        cancelConversationTimeout()
        abandonTransientAudioFocus()
        audioCaptureManager?.setMutedForTurn(true)
      }
      HandsFreeState.WAKE_WORD_DETECTED -> {
        audioCaptureManager?.setMutedForTurn(true)
      }
    }
    emitStateChange(reason ?: "state_transition")
    onStateNotificationUpdate(sm.state)
    return true
  }

  @Synchronized
  fun pauseStandby(reason: String = "user_paused") {
    cancelConversationTimeout()
    abandonTransientAudioFocus()
    audioCaptureManager?.setMutedForTurn(true)
    ServiceStateManager.stateMachine.transition(HandsFreeState.PAUSED)
    emitStateChange(reason)
    onStateNotificationUpdate(ServiceStateManager.stateMachine.state)
  }

  @Synchronized
  fun stopAll(reason: String = "stopped") {
    cancelConversationTimeout()
    abandonTransientAudioFocus()
    stopCaptureInternal()
    wakeWordManager.close()
    ServiceStateManager.stateMachine.resetAll()
    emitStateChange(reason)
    onRequestServiceStop()
  }

  private fun stopCaptureInternal() {
    audioCaptureManager?.stop()
    audioCaptureManager = null
  }

  private fun scheduleConversationTimeout(timeoutSeconds: Int) {
    cancelConversationTimeout()
    val r = Runnable {
      val sm = ServiceStateManager.stateMachine
      if (sm.state == HandsFreeState.WAKE_WORD_DETECTED || sm.state == HandsFreeState.LISTENING) {
        sm.recordConversationTimeout()
        abandonTransientAudioFocus()
        val cfg = ServiceStateManager.loadConfig(context)
        if (cfg.backgroundListeningEnabled && cfg.heyLunaEnabled && sm.serviceRunning) {
          audioCaptureManager?.setMutedForTurn(false)
        }
        emitStateChange("conversation_timeout")
        onStateNotificationUpdate(sm.state)
      }
    }
    timeoutRunnable = r
    mainHandler.postDelayed(r, timeoutSeconds.coerceIn(5, 30) * 1000L)
  }

  private fun cancelConversationTimeout() {
    timeoutRunnable?.let { mainHandler.removeCallbacks(it) }
    timeoutRunnable = null
  }

  private fun requestTransientAudioFocus() {
    val am = context.getSystemService(Context.AUDIO_SERVICE) as? AudioManager ?: return
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      val req = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK)
        .setAudioAttributes(
          AudioAttributes.Builder()
            .setUsage(AudioAttributes.USAGE_ASSISTANT)
            .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
            .build(),
        )
        .build()
      audioFocusRequest = req
      am.requestAudioFocus(req)
    }
  }

  private fun abandonTransientAudioFocus() {
    val am = context.getSystemService(Context.AUDIO_SERVICE) as? AudioManager ?: return
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      audioFocusRequest?.let { am.abandonAudioFocusRequest(it) }
      audioFocusRequest = null
    }
  }

  private fun emitStateChange(reason: String) {
    val sm = ServiceStateManager.stateMachine
    NativeEventBridge.emit(
      "onBackgroundStateChanged",
      mapOf(
        "state" to sm.state.wireName,
        "serviceRunning" to sm.serviceRunning,
        "reason" to reason,
        "lastError" to sm.lastError,
        "timestampMs" to System.currentTimeMillis(),
      ),
      context,
    )
  }
}
