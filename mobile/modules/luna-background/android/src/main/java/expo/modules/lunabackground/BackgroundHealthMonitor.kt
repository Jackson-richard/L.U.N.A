package expo.modules.lunabackground

import android.content.Context

object BackgroundHealthMonitor {
  fun collectReport(context: Context, wakeWordManager: WakeWordManager): Map<String, Any?> {
    val cfg = ServiceStateManager.loadConfig(context)
    val perms = PermissionManager.getSnapshot(context)
    val battery = BatteryOptimizationManager.inspect(context)
    val wakeInfo = wakeWordManager.inspectCapabilities(cfg.sensitivity)
    val sm = ServiceStateManager.stateMachine
    val persistedAlarms = ServiceStateManager.listPersistedAlarms(context)

    return mapOf(
      "state" to sm.state.wireName,
      "serviceRunning" to sm.serviceRunning,
      "lastError" to sm.lastError,
      "config" to mapOf(
        "heyLunaEnabled" to cfg.heyLunaEnabled,
        "backgroundListeningEnabled" to cfg.backgroundListeningEnabled,
        "proactiveSpokenRemindersEnabled" to cfg.proactiveSpokenRemindersEnabled,
        "scheduledWorkflowsEnabled" to cfg.scheduledWorkflowsEnabled,
        "sensitivity" to cfg.sensitivity.toDouble(),
        "conversationTimeoutSeconds" to cfg.conversationTimeoutSeconds,
        "activeUserId" to cfg.activeUserId,
      ),
      "permissions" to mapOf(
        "microphoneGranted" to perms.microphoneGranted,
        "notificationsGranted" to perms.notificationsGranted,
        "exactAlarmPermitted" to perms.exactAlarmPermitted,
        "microphonePrivacyBlocked" to perms.microphonePrivacyBlocked,
        "sdkInt" to perms.sdkInt,
      ),
      "battery" to mapOf(
        "ignoringBatteryOptimizations" to battery.ignoringBatteryOptimizations,
        "powerSaveModeActive" to battery.powerSaveModeActive,
        "backgroundRestricted" to battery.backgroundRestricted,
        "deviceManufacturer" to battery.deviceManufacturer,
        "deviceModel" to battery.deviceModel,
        "guidance" to battery.guidance,
      ),
      "wakeWord" to mapOf(
        "engine" to wakeInfo.engine,
        "wakeWord" to wakeInfo.wakeWord,
        "onnxRuntimeAvailable" to wakeInfo.onnxRuntimeAvailable,
        "customModelBundled" to wakeInfo.customModelBundled,
        "featureModelsBundled" to wakeInfo.featureModelsBundled,
        "modelReady" to wakeInfo.modelReady,
        "modelStatus" to wakeInfo.modelStatus,
        "statusMessage" to wakeInfo.statusMessage,
        "threshold" to wakeInfo.threshold.toDouble(),
        "cooldownMs" to wakeInfo.cooldownMs,
        "averageInferenceMs" to wakeInfo.averageInferenceMs,
      ),
      "telemetry" to mapOf(
        "wakeDetectionCount" to sm.wakeDetectionCount,
        "falseTriggerSuppressedCount" to sm.falseTriggerSuppressedCount,
        "conversationTimeoutCount" to sm.conversationTimeoutCount,
        "lastWakeConfidence" to ServiceStateManager.lastWakeConfidence.toDouble(),
        "lastInferenceLatencyMs" to ServiceStateManager.lastInferenceLatencyMs,
        "activeFramesProcessed" to ServiceStateManager.activeFramesProcessed,
        "persistedAlarmsCount" to persistedAlarms.size,
        "workerRunCount" to ServiceStateManager.getWorkerRunCount(context),
        "alarmFireCount" to ServiceStateManager.getAlarmFireCount(context),
        "lastSyncAtMs" to ServiceStateManager.getLastSyncAtMs(context),
        "lastRecoveryReason" to ServiceStateManager.getLastRecoveryReason(context),
      ),
    )
  }
}
