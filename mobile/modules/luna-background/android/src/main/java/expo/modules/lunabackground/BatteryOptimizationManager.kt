package expo.modules.lunabackground

import android.app.ActivityManager
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.PowerManager
import android.provider.Settings

data class BatteryOptimizationStatus(
  val ignoringBatteryOptimizations: Boolean,
  val powerSaveModeActive: Boolean,
  val backgroundRestricted: Boolean,
  val deviceManufacturer: String,
  val deviceModel: String,
  val guidance: String,
)

object BatteryOptimizationManager {
  fun inspect(context: Context): BatteryOptimizationStatus {
    val powerManager = context.getSystemService(Context.POWER_SERVICE) as? PowerManager
    val activityManager = context.getSystemService(Context.ACTIVITY_SERVICE) as? ActivityManager

    val ignoring = powerManager?.isIgnoringBatteryOptimizations(context.packageName) ?: false
    val powerSave = powerManager?.isPowerSaveMode ?: false
    val bgRestricted = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
      activityManager?.isBackgroundRestricted ?: false
    } else {
      false
    }

    val manufacturer = Build.MANUFACTURER ?: "Android"
    val model = Build.MODEL ?: "Device"
    val isNothingOrCmf = manufacturer.contains("Nothing", ignoreCase = true) ||
      model.contains("CMF", ignoreCase = true) ||
      model.contains("A001", ignoreCase = true)

    val guidance = when {
      bgRestricted -> "Background execution is restricted in Android Battery settings. Exact/periodic workers will defer until you open L.U.N.A."
      isNothingOrCmf && !ignoring -> "CMF / Nothing OS detected: Sleep Standby Optimization may pause standby listeners overnight unless you choose Unrestricted battery in Android settings."
      powerSave -> "Android Battery Saver is active; wake-word sensitivity and deferred WorkManager intervals automatically conserve power."
      ignoring -> "Battery optimization set to Unrestricted; scheduled WorkManager sync and permitted standby remain resilient."
      else -> "Standard Android Doze/App Standby active; WorkManager syncs periodically while reminders use AlarmManager."
    }

    return BatteryOptimizationStatus(
      ignoringBatteryOptimizations = ignoring,
      powerSaveModeActive = powerSave,
      backgroundRestricted = bgRestricted,
      deviceManufacturer = manufacturer,
      deviceModel = model,
      guidance = guidance,
    )
  }

  /**
   * Opens the standard Android Battery Optimization settings screen without requesting
   * policy-restricted auto-bypass permissions.
   */
  fun openBatterySettings(context: Context): Boolean {
    return try {
      val intent = Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS).apply {
        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      }
      context.startActivity(intent)
      true
    } catch (_: Exception) {
      PermissionManager.openAppSettings(context)
    }
  }
}
