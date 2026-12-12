package expo.modules.lunabackground

import android.app.AlarmManager
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.os.Build
import androidx.core.app.NotificationCompat

data class ScheduledAlarmOutcome(
  val scheduled: Boolean,
  val usedExactAlarm: Boolean,
  val triggerAtMs: Long,
)

enum class BootAlarmDisposition {
  RESCHEDULE_FUTURE,
  DISPATCH_MISSED_RECENT,
  DROP_EXPIRED,
}

/**
 * Pure Kotlin reconciliation rule for persisted alarms across device reboots and timezone changes.
 */
object AlarmPlanEvaluator {
  const val RECENT_MISSED_WINDOW_MS = 12 * 60 * 60 * 1000L

  fun evaluateRecovery(triggerAtMs: Long, nowMs: Long): BootAlarmDisposition {
    if (triggerAtMs > nowMs + 1000L) {
      return BootAlarmDisposition.RESCHEDULE_FUTURE
    }
    return if (nowMs - triggerAtMs <= RECENT_MISSED_WINDOW_MS) {
      BootAlarmDisposition.DISPATCH_MISSED_RECENT
    } else {
      BootAlarmDisposition.DROP_EXPIRED
    }
  }
}

class LunaAlarmReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    val id = intent.getStringExtra(LunaAlarmManager.EXTRA_ALARM_ID) ?: return
    val kind = intent.getStringExtra(LunaAlarmManager.EXTRA_KIND) ?: "reminder"
    val targetId = intent.getStringExtra(LunaAlarmManager.EXTRA_TARGET_ID) ?: ""
    val title = intent.getStringExtra(LunaAlarmManager.EXTRA_TITLE) ?: "L.U.N.A. Reminder"
    val body = intent.getStringExtra(LunaAlarmManager.EXTRA_BODY) ?: "Scheduled companion check-in."

    ServiceStateManager.recordAlarmFired(context)

    // Remove fired one-shot alarm cleanly from persisted storage
    val remaining = ServiceStateManager.listPersistedAlarms(context).filterNot { it.id == id }
    ServiceStateManager.savePersistedAlarms(context, remaining)

    if (PermissionManager.hasNotificationPermission(context)) {
      postReminderNotification(context, id, title, body)
    }

    NativeEventBridge.emit(
      "onBackgroundTaskTriggered",
      mapOf(
        "source" to "alarm_manager",
        "id" to id,
        "kind" to kind,
        "targetId" to targetId,
        "title" to title,
        "body" to body,
        "triggeredAtMs" to System.currentTimeMillis(),
      ),
      context,
    )
  }

  private fun postReminderNotification(context: Context, id: String, title: String, body: String) {
    val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return
    val channelId = "luna_background_reminders"
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && nm.getNotificationChannel(channelId) == null) {
      nm.createNotificationChannel(
        NotificationChannel(
          channelId,
          "L.U.N.A. Scheduled Triggers",
          NotificationManager.IMPORTANCE_HIGH,
        ),
      )
    }

    val launchIntent = context.packageManager.getLaunchIntentForPackage(context.packageName)
    val contentPi = if (launchIntent != null) {
      PendingIntent.getActivity(
        context,
        id.hashCode(),
        launchIntent,
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
      )
    } else {
      null
    }

    val notification = NotificationCompat.Builder(context, channelId)
      .setSmallIcon(android.R.drawable.ic_dialog_info)
      .setContentTitle(title)
      .setContentText(body)
      .setAutoCancel(true)
      .setPriority(NotificationCompat.PRIORITY_HIGH)
      .setContentIntent(contentPi)
      .build()

    nm.notify(id.hashCode(), notification)
  }
}

object LunaAlarmManager {
  const val EXTRA_ALARM_ID = "alarm_id"
  const val EXTRA_KIND = "kind"
  const val EXTRA_TARGET_ID = "target_id"
  const val EXTRA_TITLE = "title"
  const val EXTRA_BODY = "body"

  fun scheduleAlarm(context: Context, spec: PersistedAlarmSpec): ScheduledAlarmOutcome {
    val am = context.getSystemService(Context.ALARM_SERVICE) as? AlarmManager
      ?: return ScheduledAlarmOutcome(false, false, spec.triggerAtMs)

    val pi = buildPendingIntent(context, spec)
    val exactAllowed = PermissionManager.canScheduleExactAlarms(context)
    val triggerMs = maxOf(spec.triggerAtMs, System.currentTimeMillis() + 500L)

    val usedExact = if (exactAllowed) {
      try {
        am.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, triggerMs, pi)
        true
      } catch (_: SecurityException) {
        am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, triggerMs, pi)
        false
      }
    } else {
      am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, triggerMs, pi)
      false
    }

    val existing = ServiceStateManager.listPersistedAlarms(context).filterNot { it.id == spec.id }
    val savedSpec = spec.copy(triggerAtMs = triggerMs, usedExactAlarm = usedExact)
    ServiceStateManager.savePersistedAlarms(context, existing + savedSpec)

    return ScheduledAlarmOutcome(
      scheduled = true,
      usedExactAlarm = usedExact,
      triggerAtMs = triggerMs,
    )
  }

  fun cancelAlarm(context: Context, alarmId: String): Boolean {
    val am = context.getSystemService(Context.ALARM_SERVICE) as? AlarmManager
    val existing = ServiceStateManager.listPersistedAlarms(context)
    val target = existing.firstOrNull { it.id == alarmId }
      ?: PersistedAlarmSpec(alarmId, "reminder", "", "", "", 0L)
    if (am != null) {
      val pi = buildPendingIntent(context, target)
      am.cancel(pi)
      pi.cancel()
    }
    ServiceStateManager.savePersistedAlarms(context, existing.filterNot { it.id == alarmId })
    return true
  }

  fun cancelAll(context: Context) {
    val existing = ServiceStateManager.listPersistedAlarms(context)
    for (alarm in existing) {
      cancelAlarm(context, alarm.id)
    }
    ServiceStateManager.savePersistedAlarms(context, emptyList())
  }

  fun rescheduleAllPersisted(context: Context, nowMs: Long = System.currentTimeMillis()): Int {
    val existing = ServiceStateManager.listPersistedAlarms(context)
    val kept = mutableListOf<PersistedAlarmSpec>()
    var restored = 0

    for (alarm in existing) {
      when (AlarmPlanEvaluator.evaluateRecovery(alarm.triggerAtMs, nowMs)) {
        BootAlarmDisposition.RESCHEDULE_FUTURE -> {
          scheduleAlarm(context, alarm)
          kept.add(alarm)
          restored += 1
        }
        BootAlarmDisposition.DISPATCH_MISSED_RECENT -> {
          scheduleAlarm(context, alarm.copy(triggerAtMs = nowMs + 3000L))
          kept.add(alarm.copy(triggerAtMs = nowMs + 3000L))
          restored += 1
        }
        BootAlarmDisposition.DROP_EXPIRED -> Unit
      }
    }
    ServiceStateManager.savePersistedAlarms(context, kept)
    return restored
  }

  private fun buildPendingIntent(context: Context, spec: PersistedAlarmSpec): PendingIntent {
    val intent = Intent(context, LunaAlarmReceiver::class.java).apply {
      action = "expo.modules.lunabackground.ALARM_${spec.id}"
      putExtra(EXTRA_ALARM_ID, spec.id)
      putExtra(EXTRA_KIND, spec.kind)
      putExtra(EXTRA_TARGET_ID, spec.targetId)
      putExtra(EXTRA_TITLE, spec.title)
      putExtra(EXTRA_BODY, spec.body)
    }
    return PendingIntent.getBroadcast(
      context,
      spec.id.hashCode(),
      intent,
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )
  }
}
