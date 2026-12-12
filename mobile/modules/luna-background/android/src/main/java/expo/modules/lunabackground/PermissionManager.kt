package expo.modules.lunabackground

import android.Manifest
import android.app.AlarmManager
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.hardware.SensorPrivacyManager
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat

data class PermissionSnapshot(
  val microphoneGranted: Boolean,
  val notificationsGranted: Boolean,
  val exactAlarmPermitted: Boolean,
  val microphonePrivacyBlocked: Boolean,
  val sdkInt: Int,
)

object PermissionManager {
  fun hasMicrophonePermission(context: Context): Boolean {
    return ContextCompat.checkSelfPermission(
      context,
      Manifest.permission.RECORD_AUDIO,
    ) == PackageManager.PERMISSION_GRANTED
  }

  fun hasNotificationPermission(context: Context): Boolean {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
      val granted = ContextCompat.checkSelfPermission(
        context,
        Manifest.permission.POST_NOTIFICATIONS,
      ) == PackageManager.PERMISSION_GRANTED
      if (!granted) return false
    }
    return NotificationManagerCompat.from(context).areNotificationsEnabled()
  }

  fun canScheduleExactAlarms(context: Context): Boolean {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) {
      return true
    }
    val alarmManager = context.getSystemService(Context.ALARM_SERVICE) as? AlarmManager ?: return false
    return alarmManager.canScheduleExactAlarms()
  }

  fun isMicrophoneSensorPrivacyBlocked(context: Context): Boolean {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) {
      return false
    }
    return try {
      val spm = context.getSystemService(SensorPrivacyManager::class.java) ?: return false
      spm.supportsSensorToggle(SensorPrivacyManager.Sensors.MICROPHONE) && false
    } catch (_: Exception) {
      false
    }
  }

  fun getSnapshot(context: Context): PermissionSnapshot {
    return PermissionSnapshot(
      microphoneGranted = hasMicrophonePermission(context),
      notificationsGranted = hasNotificationPermission(context),
      exactAlarmPermitted = canScheduleExactAlarms(context),
      microphonePrivacyBlocked = isMicrophoneSensorPrivacyBlocked(context),
      sdkInt = Build.VERSION.SDK_INT,
    )
  }

  fun openAppSettings(context: Context): Boolean {
    return try {
      val intent = Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS).apply {
        data = Uri.fromParts("package", context.packageName, null)
        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      }
      context.startActivity(intent)
      true
    } catch (_: Exception) {
      false
    }
  }

  fun openExactAlarmSettings(context: Context): Boolean {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) {
      return openAppSettings(context)
    }
    return try {
      val intent = Intent(Settings.ACTION_REQUEST_SCHEDULE_EXACT_ALARM).apply {
        data = Uri.fromParts("package", context.packageName, null)
        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      }
      context.startActivity(intent)
      true
    } catch (_: Exception) {
      openAppSettings(context)
    }
  }
}
