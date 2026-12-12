package expo.modules.lunabackground

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import android.os.PowerManager
import androidx.core.app.NotificationCompat

/**
 * Permitted Android microphone Foreground Service displaying an explicit ongoing notification
 * with Pause & Stop controls. Releases microphone cleanly when paused/disabled/revoked.
 */
class LunaForegroundService : Service() {
  companion object {
    const val CHANNEL_ID = "luna_background_mic"
    const val NOTIFICATION_ID = 8042

    const val ACTION_START_STANDBY = "expo.modules.lunabackground.ACTION_START_STANDBY"
    const val ACTION_PAUSE_STANDBY = "expo.modules.lunabackground.ACTION_PAUSE_STANDBY"
    const val ACTION_STOP_SERVICE = "expo.modules.lunabackground.ACTION_STOP_SERVICE"
    const val ACTION_UPDATE_STATE = "expo.modules.lunabackground.ACTION_UPDATE_STATE"
    const val ACTION_DIAGNOSTIC_WAKE = "expo.modules.lunabackground.ACTION_DIAGNOSTIC_WAKE"
    const val EXTRA_STATE = "extra_state"
    const val EXTRA_REASON = "extra_reason"

    @Volatile
    var activeInstance: LunaForegroundService? = null
      private set

    fun startStandby(context: Context): Boolean {
      if (!PermissionManager.hasMicrophonePermission(context)) {
        return false
      }
      val intent = Intent(context, LunaForegroundService::class.java).apply {
        action = ACTION_START_STANDBY
      }
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
        context.startForegroundService(intent)
      } else {
        context.startService(intent)
      }
      return true
    }

    fun stopService(context: Context) {
      val intent = Intent(context, LunaForegroundService::class.java).apply {
        action = ACTION_STOP_SERVICE
      }
      context.startService(intent)
    }
  }

  private var voiceController: BackgroundVoiceController? = null
  private var wakeLock: PowerManager.WakeLock? = null

  override fun onCreate() {
    super.onCreate()
    activeInstance = this
    ensureNotificationChannel()
    voiceController = BackgroundVoiceController(
      context = applicationContext,
      onStateNotificationUpdate = { state -> updateNotification(state) },
      onRequestServiceStop = { shutdownSelf() },
    )
  }

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    val action = intent?.action ?: ACTION_START_STANDBY
    when (action) {
      ACTION_STOP_SERVICE -> {
        val cfg = ServiceStateManager.loadConfig(this)
        ServiceStateManager.saveConfig(this, cfg.copy(backgroundListeningEnabled = false))
        voiceController?.stopAll("notification_stop")
        shutdownSelf()
        return START_NOT_STICKY
      }
      ACTION_PAUSE_STANDBY -> {
        voiceController?.pauseStandby("notification_pause")
        updateNotification(HandsFreeState.PAUSED)
        return START_STICKY
      }
      ACTION_UPDATE_STATE -> {
        val next = intent?.getStringExtra(EXTRA_STATE) ?: HandsFreeState.STANDBY.wireName
        val reason = intent?.getStringExtra(EXTRA_REASON)
        voiceController?.setConversationState(next, reason)
        return START_STICKY
      }
      ACTION_DIAGNOSTIC_WAKE -> {
        acquireBoundedWakeLock()
        voiceController?.triggerWakeDetection(0.95f, isDiagnostic = true)
        return START_STICKY
      }
      else -> {
        if (!PermissionManager.hasMicrophonePermission(this)) {
          shutdownSelf()
          return START_NOT_STICKY
        }
        val cfg = ServiceStateManager.loadConfig(this)
        if (!cfg.backgroundListeningEnabled || !cfg.heyLunaEnabled) {
          shutdownSelf()
          return START_NOT_STICKY
        }
        startAsMicrophoneForeground(HandsFreeState.STANDBY)
        voiceController?.startStandby(cfg)
        return START_STICKY
      }
    }
  }

  fun getVoiceController(): BackgroundVoiceController? = voiceController

  private fun startAsMicrophoneForeground(state: HandsFreeState) {
    val notification = buildNotification(state)
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
      startForeground(
        NOTIFICATION_ID,
        notification,
        ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE,
      )
    } else {
      startForeground(NOTIFICATION_ID, notification)
    }
  }

  private fun updateNotification(state: HandsFreeState) {
    val nm = getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return
    nm.notify(NOTIFICATION_ID, buildNotification(state))
  }

  private fun buildNotification(state: HandsFreeState): Notification {
    val launchIntent = packageManager.getLaunchIntentForPackage(packageName)
    val contentPi = if (launchIntent != null) {
      PendingIntent.getActivity(
        this,
        100,
        launchIntent,
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
      )
    } else {
      null
    }

    val pauseIntent = Intent(this, LunaForegroundService::class.java).apply {
      action = if (state == HandsFreeState.PAUSED) ACTION_START_STANDBY else ACTION_PAUSE_STANDBY
    }
    val pausePi = PendingIntent.getService(
      this,
      101,
      pauseIntent,
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )

    val stopIntent = Intent(this, LunaForegroundService::class.java).apply {
      action = ACTION_STOP_SERVICE
    }
    val stopPi = PendingIntent.getService(
      this,
      102,
      stopIntent,
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )

    val statusText = when (state) {
      HandsFreeState.STANDBY -> "Hands-free standby active · Listening locally for 'Hey LUNA'"
      HandsFreeState.WAKE_WORD_DETECTED,
      HandsFreeState.LISTENING -> "Microphone active · Listening for your command"
      HandsFreeState.THINKING -> "L.U.N.A. is thinking..."
      HandsFreeState.SPEAKING -> "L.U.N.A. is speaking (wake detection paused)"
      HandsFreeState.PAUSED -> "Hands-free standby paused"
      else -> "L.U.N.A. Background Companion"
    }

    val toggleLabel = if (state == HandsFreeState.PAUSED) "Resume" else "Pause"

    return NotificationCompat.Builder(this, CHANNEL_ID)
      .setContentTitle("L.U.N.A. Hands-Free Mode")
      .setContentText(statusText)
      .setSmallIcon(android.R.drawable.ic_btn_speak_now)
      .setOngoing(true)
      .setOnlyAlertOnce(true)
      .setCategory(NotificationCompat.CATEGORY_SERVICE)
      .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
      .setContentIntent(contentPi)
      .addAction(0, toggleLabel, pausePi)
      .addAction(0, "Stop", stopPi)
      .build()
  }

  private fun ensureNotificationChannel() {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      val nm = getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return
      val existing = nm.getNotificationChannel(CHANNEL_ID)
      if (existing == null) {
        val channel = NotificationChannel(
          CHANNEL_ID,
          "L.U.N.A. Hands-Free Standby",
          NotificationManager.IMPORTANCE_LOW,
        ).apply {
          description = "Persistent visibility indicator whenever local wake-word standby is enabled."
          setShowBadge(false)
        }
        nm.createNotificationChannel(channel)
      }
    }
  }

  private fun acquireBoundedWakeLock() {
    try {
      val pm = getSystemService(Context.POWER_SERVICE) as? PowerManager ?: return
      if (wakeLock == null) {
        wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "LUNA:WakeTurnLock").apply {
          setReferenceCounted(false)
        }
      }
      wakeLock?.acquire(20_000L)
    } catch (_: Exception) {
    }
  }

  private fun releaseWakeLock() {
    try {
      if (wakeLock?.isHeld == true) {
        wakeLock?.release()
      }
    } catch (_: Exception) {
    }
    wakeLock = null
  }

  private fun shutdownSelf() {
    releaseWakeLock()
    stopForeground(STOP_FOREGROUND_REMOVE)
    stopSelf()
  }

  override fun onDestroy() {
    activeInstance = null
    releaseWakeLock()
    voiceController?.stopAll("service_destroyed")
    voiceController = null
    super.onDestroy()
  }

  override fun onBind(intent: Intent?): IBinder? = null
}
