package expo.modules.lunabackground

import android.content.Context
import android.content.SharedPreferences
import org.json.JSONArray
import org.json.JSONObject

enum class HandsFreeState(val wireName: String) {
  DISABLED("DISABLED"),
  STANDBY("STANDBY"),
  WAKE_WORD_DETECTED("WAKE_WORD_DETECTED"),
  LISTENING("LISTENING"),
  THINKING("THINKING"),
  SPEAKING("SPEAKING"),
  INTERRUPTED("INTERRUPTED"),
  ERROR("ERROR"),
  PAUSED("PAUSED");

  companion object {
    fun fromWire(value: String?): HandsFreeState {
      return entries.firstOrNull { it.wireName.equals(value, ignoreCase = true) } ?: DISABLED
    }
  }
}

data class BackgroundConfig(
  val heyLunaEnabled: Boolean = false,
  val backgroundListeningEnabled: Boolean = false,
  val proactiveSpokenRemindersEnabled: Boolean = false,
  val scheduledWorkflowsEnabled: Boolean = true,
  val sensitivity: Float = 0.65f,
  val conversationTimeoutSeconds: Int = 12,
  val activeUserId: String = "guest",
)

data class PersistedAlarmSpec(
  val id: String,
  val kind: String,
  val targetId: String,
  val title: String,
  val body: String,
  val triggerAtMs: Long,
  val requiresNetwork: Boolean = false,
  val usedExactAlarm: Boolean = false,
)

/**
 * Pure Kotlin state machine enforcing legal hands-free transitions, duplicate wake-word
 * suppression, echo lockout while speaking, and clean shutdown invariants.
 * Separated cleanly from Android Context so JVM unit tests can exercise every transition.
 */
class HandsFreeStateMachine(
  private val wakeCooldownMs: Long = 3500L,
  private val nowProvider: () -> Long = { System.currentTimeMillis() },
) {
  @Volatile
  var state: HandsFreeState = HandsFreeState.DISABLED
    private set

  @Volatile
  var serviceRunning: Boolean = false
    private set

  @Volatile
  var lastWakeTriggerAtMs: Long = 0L
    private set

  @Volatile
  var lastError: String? = null
    private set

  @Volatile
  var falseTriggerSuppressedCount: Int = 0
    private set

  @Volatile
  var wakeDetectionCount: Int = 0
    private set

  @Volatile
  var conversationTimeoutCount: Int = 0
    private set

  fun markServiceRunning(running: Boolean) {
    serviceRunning = running
    if (!running && state != HandsFreeState.PAUSED) {
      state = HandsFreeState.DISABLED
    }
  }

  fun canProcessWakeWord(isMutedOrRevoked: Boolean): Boolean {
    if (isMutedOrRevoked) {
      return false
    }
    if (!serviceRunning || state != HandsFreeState.STANDBY) {
      falseTriggerSuppressedCount += 1
      return false
    }
    val elapsed = nowProvider() - lastWakeTriggerAtMs
    if (lastWakeTriggerAtMs > 0L && elapsed < wakeCooldownMs) {
      falseTriggerSuppressedCount += 1
      return false
    }
    return true
  }

  fun transition(next: HandsFreeState, errorMessage: String? = null): Boolean {
    val allowed = when (state) {
      HandsFreeState.DISABLED -> next == HandsFreeState.STANDBY || next == HandsFreeState.PAUSED || next == HandsFreeState.ERROR
      HandsFreeState.STANDBY -> next in setOf(
        HandsFreeState.DISABLED,
        HandsFreeState.PAUSED,
        HandsFreeState.WAKE_WORD_DETECTED,
        HandsFreeState.LISTENING,
        HandsFreeState.THINKING,
        HandsFreeState.SPEAKING,
        HandsFreeState.ERROR,
      )
      HandsFreeState.WAKE_WORD_DETECTED -> next in setOf(
        HandsFreeState.LISTENING,
        HandsFreeState.STANDBY,
        HandsFreeState.INTERRUPTED,
        HandsFreeState.DISABLED,
        HandsFreeState.PAUSED,
        HandsFreeState.ERROR,
      )
      HandsFreeState.LISTENING -> next in setOf(
        HandsFreeState.THINKING,
        HandsFreeState.STANDBY,
        HandsFreeState.INTERRUPTED,
        HandsFreeState.DISABLED,
        HandsFreeState.PAUSED,
        HandsFreeState.ERROR,
      )
      HandsFreeState.THINKING -> next in setOf(
        HandsFreeState.SPEAKING,
        HandsFreeState.STANDBY,
        HandsFreeState.INTERRUPTED,
        HandsFreeState.DISABLED,
        HandsFreeState.PAUSED,
        HandsFreeState.ERROR,
      )
      HandsFreeState.SPEAKING -> next in setOf(
        HandsFreeState.STANDBY,
        HandsFreeState.LISTENING,
        HandsFreeState.INTERRUPTED,
        HandsFreeState.DISABLED,
        HandsFreeState.PAUSED,
        HandsFreeState.ERROR,
      )
      HandsFreeState.INTERRUPTED -> next in setOf(
        HandsFreeState.STANDBY,
        HandsFreeState.LISTENING,
        HandsFreeState.DISABLED,
        HandsFreeState.PAUSED,
        HandsFreeState.ERROR,
      )
      HandsFreeState.PAUSED -> next in setOf(
        HandsFreeState.STANDBY,
        HandsFreeState.DISABLED,
        HandsFreeState.ERROR,
      )
      HandsFreeState.ERROR -> next in setOf(
        HandsFreeState.STANDBY,
        HandsFreeState.DISABLED,
        HandsFreeState.PAUSED,
      )
    }

    if (!allowed && next != state) {
      return false
    }

    state = next
    lastError = if (next == HandsFreeState.ERROR) errorMessage else null
    if (next == HandsFreeState.WAKE_WORD_DETECTED) {
      lastWakeTriggerAtMs = nowProvider()
      wakeDetectionCount += 1
    }
    return true
  }

  fun recordConversationTimeout() {
    conversationTimeoutCount += 1
    if (state == HandsFreeState.LISTENING || state == HandsFreeState.WAKE_WORD_DETECTED) {
      state = if (serviceRunning) HandsFreeState.STANDBY else HandsFreeState.DISABLED
    }
  }

  fun resetAll() {
    state = HandsFreeState.DISABLED
    serviceRunning = false
    lastError = null
  }
}

object ServiceStateManager {
  private const val PREFS_NAME = "luna_background_state_v1"
  private const val KEY_CONFIG = "background_config"
  private const val KEY_ALARMS = "persisted_alarms"
  private const val KEY_LAST_SYNC_AT = "last_worker_sync_at"
  private const val KEY_LAST_RECOVERY_REASON = "last_recovery_reason"
  private const val KEY_PENDING_TRIGGER = "pending_background_trigger"
  private const val KEY_WORKER_RUN_COUNT = "worker_run_count"
  private const val KEY_ALARM_FIRE_COUNT = "alarm_fire_count"

  val stateMachine = HandsFreeStateMachine()

  @Volatile
  var lastWakeConfidence: Float = 0f

  @Volatile
  var lastInferenceLatencyMs: Double = 0.0

  @Volatile
  var wakeWordModelStatus: String = "missing_custom_model"

  @Volatile
  var wakeWordModelReady: Boolean = false

  @Volatile
  var activeFramesProcessed: Long = 0L

  private fun prefs(context: Context): SharedPreferences {
    return context.applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
  }

  fun loadConfig(context: Context): BackgroundConfig {
    val raw = prefs(context).getString(KEY_CONFIG, null) ?: return BackgroundConfig()
    return try {
      val json = JSONObject(raw)
      BackgroundConfig(
        heyLunaEnabled = json.optBoolean("heyLunaEnabled", false),
        backgroundListeningEnabled = json.optBoolean("backgroundListeningEnabled", false),
        proactiveSpokenRemindersEnabled = json.optBoolean("proactiveSpokenRemindersEnabled", false),
        scheduledWorkflowsEnabled = json.optBoolean("scheduledWorkflowsEnabled", true),
        sensitivity = json.optDouble("sensitivity", 0.65).toFloat().coerceIn(0.15f, 0.95f),
        conversationTimeoutSeconds = json.optInt("conversationTimeoutSeconds", 12).coerceIn(5, 30),
        activeUserId = json.optString("activeUserId", "guest"),
      )
    } catch (_: Exception) {
      BackgroundConfig()
    }
  }

  fun saveConfig(context: Context, config: BackgroundConfig) {
    val json = JSONObject().apply {
      put("heyLunaEnabled", config.heyLunaEnabled)
      put("backgroundListeningEnabled", config.backgroundListeningEnabled)
      put("proactiveSpokenRemindersEnabled", config.proactiveSpokenRemindersEnabled)
      put("scheduledWorkflowsEnabled", config.scheduledWorkflowsEnabled)
      put("sensitivity", config.sensitivity.toDouble())
      put("conversationTimeoutSeconds", config.conversationTimeoutSeconds)
      put("activeUserId", config.activeUserId)
    }
    prefs(context).edit().putString(KEY_CONFIG, json.toString()).apply()
  }

  fun listPersistedAlarms(context: Context): List<PersistedAlarmSpec> {
    val raw = prefs(context).getString(KEY_ALARMS, null) ?: return emptyList()
    return try {
      val arr = JSONArray(raw)
      buildList {
        for (i in 0 until arr.length()) {
          val obj = arr.getJSONObject(i)
          add(
            PersistedAlarmSpec(
              id = obj.getString("id"),
              kind = obj.optString("kind", "reminder"),
              targetId = obj.optString("targetId", ""),
              title = obj.optString("title", "L.U.N.A. Reminder"),
              body = obj.optString("body", ""),
              triggerAtMs = obj.optLong("triggerAtMs", 0L),
              requiresNetwork = obj.optBoolean("requiresNetwork", false),
              usedExactAlarm = obj.optBoolean("usedExactAlarm", false),
            ),
          )
        }
      }
    } catch (_: Exception) {
      emptyList()
    }
  }

  fun savePersistedAlarms(context: Context, alarms: List<PersistedAlarmSpec>) {
    val arr = JSONArray()
    for (alarm in alarms) {
      arr.put(
        JSONObject().apply {
          put("id", alarm.id)
          put("kind", alarm.kind)
          put("targetId", alarm.targetId)
          put("title", alarm.title)
          put("body", alarm.body)
          put("triggerAtMs", alarm.triggerAtMs)
          put("requiresNetwork", alarm.requiresNetwork)
          put("usedExactAlarm", alarm.usedExactAlarm)
        },
      )
    }
    prefs(context).edit().putString(KEY_ALARMS, arr.toString()).apply()
  }

  fun recordWorkerExecution(context: Context, timestampMs: Long) {
    val p = prefs(context)
    val next = p.getInt(KEY_WORKER_RUN_COUNT, 0) + 1
    p.edit()
      .putLong(KEY_LAST_SYNC_AT, timestampMs)
      .putInt(KEY_WORKER_RUN_COUNT, next)
      .apply()
  }

  fun getWorkerRunCount(context: Context): Int = prefs(context).getInt(KEY_WORKER_RUN_COUNT, 0)

  fun getLastSyncAtMs(context: Context): Long = prefs(context).getLong(KEY_LAST_SYNC_AT, 0L)

  fun recordAlarmFired(context: Context) {
    val p = prefs(context)
    val next = p.getInt(KEY_ALARM_FIRE_COUNT, 0) + 1
    p.edit().putInt(KEY_ALARM_FIRE_COUNT, next).apply()
  }

  fun getAlarmFireCount(context: Context): Int = prefs(context).getInt(KEY_ALARM_FIRE_COUNT, 0)

  fun setLastRecoveryReason(context: Context, reason: String?) {
    val editor = prefs(context).edit()
    if (reason.isNullOrBlank()) {
      editor.remove(KEY_LAST_RECOVERY_REASON)
    } else {
      editor.putString(KEY_LAST_RECOVERY_REASON, reason)
    }
    editor.apply()
  }

  fun getLastRecoveryReason(context: Context): String? {
    return prefs(context).getString(KEY_LAST_RECOVERY_REASON, null)
  }

  fun storePendingTrigger(context: Context, payload: Map<String, Any?>) {
    val obj = JSONObject()
    payload.forEach { (k, v) -> obj.put(k, v) }
    prefs(context).edit().putString(KEY_PENDING_TRIGGER, obj.toString()).apply()
  }

  fun consumePendingTrigger(context: Context): Map<String, Any?>? {
    val raw = prefs(context).getString(KEY_PENDING_TRIGGER, null) ?: return null
    prefs(context).edit().remove(KEY_PENDING_TRIGGER).apply()
    return try {
      val obj = JSONObject(raw)
      buildMap {
        val keys = obj.keys()
        while (keys.hasNext()) {
          val k = keys.next()
          put(k, obj.opt(k))
        }
      }
    } catch (_: Exception) {
      null
    }
  }
}
