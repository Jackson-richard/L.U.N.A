package expo.modules.lunabackground

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

/**
 * Handles BOOT_COMPLETED, MY_PACKAGE_REPLACED, TIME_SET, and TIMEZONE_CHANGED.
 * Restores AlarmManager schedules and WorkManager evaluation without violating Android 15/16
 * microphone foreground service launch restrictions from background boot events.
 */
class LunaBootReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    val action = intent.action ?: return
    val isHandledAction = action == Intent.ACTION_BOOT_COMPLETED ||
      action == Intent.ACTION_MY_PACKAGE_REPLACED ||
      action == Intent.ACTION_TIME_CHANGED ||
      action == Intent.ACTION_TIMEZONE_CHANGED
    if (!isHandledAction) return

    val restoredAlarms = LunaAlarmManager.rescheduleAllPersisted(context)
    val cfg = ServiceStateManager.loadConfig(context)
    if (cfg.scheduledWorkflowsEnabled) {
      LunaWorkManager.ensurePeriodicSync(context)
      LunaWorkManager.enqueueImmediateReconcile(context, "recovery_$action", requiresNetwork = false)
    }

    // Never attempt restricted microphone foreground launch from BOOT_COMPLETED on Android 15+/16.
    if (cfg.backgroundListeningEnabled && cfg.heyLunaEnabled) {
      ServiceStateManager.stateMachine.transition(HandsFreeState.PAUSED)
      ServiceStateManager.setLastRecoveryReason(
        context,
        "Recovered $restoredAlarms scheduled alarm(s) after $action; open L.U.N.A. to resume hands-free mic standby cleanly.",
      )
    } else {
      ServiceStateManager.setLastRecoveryReason(
        context,
        "Recovered $restoredAlarms scheduled alarm(s) after $action.",
      )
    }
  }
}
