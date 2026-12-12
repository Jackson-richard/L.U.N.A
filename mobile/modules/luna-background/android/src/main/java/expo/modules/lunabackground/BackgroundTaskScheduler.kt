package expo.modules.lunabackground

import android.content.Context

object BackgroundTaskScheduler {
  fun scheduleAlarmTask(
    context: Context,
    id: String,
    kind: String,
    targetId: String,
    title: String,
    body: String,
    triggerAtMs: Long,
    requiresNetwork: Boolean,
  ): Map<String, Any?> {
    val outcome = LunaAlarmManager.scheduleAlarm(
      context,
      PersistedAlarmSpec(
        id = id,
        kind = kind,
        targetId = targetId,
        title = title,
        body = body,
        triggerAtMs = triggerAtMs,
        requiresNetwork = requiresNetwork,
      ),
    )
    return mapOf(
      "scheduled" to outcome.scheduled,
      "usedExactAlarm" to outcome.usedExactAlarm,
      "triggerAtMs" to outcome.triggerAtMs,
      "id" to id,
    )
  }

  fun cancelAlarmTask(context: Context, id: String): Boolean {
    return LunaAlarmManager.cancelAlarm(context, id)
  }

  fun syncPeriodicWorker(context: Context, enabled: Boolean, requiresNetwork: Boolean = true) {
    if (enabled) {
      LunaWorkManager.ensurePeriodicSync(context, requiresNetwork)
    } else {
      LunaWorkManager.cancelPeriodicSync(context)
    }
  }

  fun triggerImmediateSync(context: Context, reason: String, requiresNetwork: Boolean = false) {
    LunaWorkManager.enqueueImmediateReconcile(context, reason, requiresNetwork)
  }

  fun cancelAll(context: Context) {
    LunaAlarmManager.cancelAll(context)
    LunaWorkManager.cancelAll(context)
  }
}
