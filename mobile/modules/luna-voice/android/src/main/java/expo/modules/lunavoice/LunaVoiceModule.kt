package expo.modules.lunavoice

import android.Manifest
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.speech.RecognitionListener
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import androidx.core.content.ContextCompat
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.util.Locale
import java.util.UUID

class LunaVoiceModule : Module() {
  private val mainHandler = Handler(Looper.getMainLooper())
  private var speechRecognizer: SpeechRecognizer? = null
  private var isListening = false
  private var hasFinalResultForSession = false

  private var tts: TextToSpeech? = null
  @Volatile private var ttsReady = false
  @Volatile private var ttsInitializing = false
  private val ttsInitCallbacks = mutableListOf<(Boolean) -> Unit>()
  private var ttsCancelledWhileInitializing = false
  private var audioFocusRequest: AudioFocusRequest? = null

  private val reactContext: Context
    get() = appContext.reactContext ?: throw IllegalStateException("React context unavailable")

  override fun definition() = ModuleDefinition {
    Name("LunaVoice")

    Events(
      "onSpeechPartialResult",
      "onSpeechFinalResult",
      "onSpeechRmsChanged",
      "onSpeechStateChanged",
      "onSpeechError",
      "onOfflineTtsStart",
      "onOfflineTtsDone",
      "onOfflineTtsError",
    )

    Function("isSpeechRecognitionAvailable") {
      val ctx = appContext.reactContext ?: return@Function false
      SpeechRecognizer.isRecognitionAvailable(ctx)
    }

    Function("hasMicrophonePermission") {
      val ctx = appContext.reactContext ?: return@Function false
      ContextCompat.checkSelfPermission(ctx, Manifest.permission.RECORD_AUDIO) ==
        PackageManager.PERMISSION_GRANTED
    }

    AsyncFunction("startListening") { languageTag: String?, promise: Promise ->
      val ctx = appContext.reactContext
      if (ctx == null) {
        promise.reject("E_CONTEXT", "Android application context is unavailable.", null)
        return@AsyncFunction
      }

      if (ContextCompat.checkSelfPermission(ctx, Manifest.permission.RECORD_AUDIO) !=
        PackageManager.PERMISSION_GRANTED
      ) {
        promise.reject(
          "E_PERMISSION",
          "Microphone permission is required for speech recognition.",
          null,
        )
        return@AsyncFunction
      }

      if (!SpeechRecognizer.isRecognitionAvailable(ctx)) {
        promise.reject(
          "E_UNAVAILABLE",
          "Android SpeechRecognizer service is not available on this device.",
          null,
        )
        return@AsyncFunction
      }

      val resolvedLocale = (languageTag ?: "en-US").ifBlank { "en-US" }
      mainHandler.post {
        try {
          teardownRecognizerLocked()
          val recognizer = SpeechRecognizer.createSpeechRecognizer(ctx)
          hasFinalResultForSession = false
          recognizer.setRecognitionListener(createRecognitionListener())

          val intent = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
            putExtra(
              RecognizerIntent.EXTRA_LANGUAGE_MODEL,
              RecognizerIntent.LANGUAGE_MODEL_FREE_FORM,
            )
            putExtra(RecognizerIntent.EXTRA_LANGUAGE, resolvedLocale)
            putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true)
            putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1)
            putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_MINIMUM_LENGTH_MILLIS, 400L)
            putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_COMPLETE_SILENCE_LENGTH_MILLIS, 1750L)
            putExtra(
              RecognizerIntent.EXTRA_SPEECH_INPUT_POSSIBLY_COMPLETE_SILENCE_LENGTH_MILLIS,
              1350L,
            )
          }

          speechRecognizer = recognizer
          isListening = true
          recognizer.startListening(intent)
          sendEvent("onSpeechStateChanged", mapOf("state" to "listening"))
          promise.resolve(true)
        } catch (t: Throwable) {
          isListening = false
          promise.reject("E_START_FAILED", t.message ?: "Failed to start SpeechRecognizer", t)
        }
      }
    }

    AsyncFunction("stopListening") { promise: Promise ->
      mainHandler.post {
        try {
          if (isListening) {
            speechRecognizer?.stopListening()
          }
          promise.resolve(true)
        } catch (t: Throwable) {
          promise.reject("E_STOP_FAILED", t.message ?: "Failed to stop SpeechRecognizer", t)
        }
      }
    }

    AsyncFunction("cancelListening") { promise: Promise ->
      mainHandler.post {
        teardownRecognizerLocked()
        sendEvent("onSpeechStateChanged", mapOf("state" to "ended"))
        promise.resolve(true)
      }
    }

    AsyncFunction("speakOffline") { text: String, speechRate: Double?, languageTag: String?, promise: Promise ->
      val ctx = appContext.reactContext
      if (ctx == null) {
        promise.reject("E_CONTEXT", "Android application context is unavailable.", null)
        return@AsyncFunction
      }
      val rate = (speechRate ?: 1.0).coerceIn(0.7, 1.5).toFloat()
      val locale = (languageTag ?: "en-US").ifBlank { "en-US" }
      val utteranceId = "luna-tts-${UUID.randomUUID()}"

      mainHandler.post {
        ensureTtsInitialized(ctx) { success ->
          if (!success) {
            sendEvent(
              "onOfflineTtsError",
              mapOf("utteranceId" to utteranceId, "message" to "Offline Android TTS unavailable."),
            )
            return@ensureTtsInitialized
          }
          dispatchTtsSpeak(utteranceId, text, rate, locale)
        }
      }
      promise.resolve(utteranceId)
    }

    AsyncFunction("stopOfflineSpeaking") { promise: Promise ->
      mainHandler.post {
        ttsCancelledWhileInitializing = true
        ttsInitCallbacks.clear()
        tts?.stop()
        abandonAudioFocus()
        promise.resolve(true)
      }
    }

    OnDestroy {
      mainHandler.post {
        teardownRecognizerLocked()
        ttsCancelledWhileInitializing = true
        ttsInitCallbacks.clear()
        tts?.stop()
        tts?.shutdown()
        tts = null
        ttsReady = false
        ttsInitializing = false
        abandonAudioFocus()
      }
    }
  }

  private fun teardownRecognizerLocked() {
    isListening = false
    try {
      speechRecognizer?.cancel()
      speechRecognizer?.destroy()
    } catch (_: Throwable) {
      // Ignore cleanup errors when Android tears down recognition binder.
    } finally {
      speechRecognizer = null
    }
  }

  private fun createRecognitionListener(): RecognitionListener {
    return object : RecognitionListener {
      override fun onReadyForSpeech(params: Bundle?) {
        sendEvent("onSpeechStateChanged", mapOf("state" to "ready"))
      }

      override fun onBeginningOfSpeech() {
        sendEvent("onSpeechStateChanged", mapOf("state" to "listening"))
      }

      override fun onRmsChanged(rmsdB: Float) {
        sendEvent("onSpeechRmsChanged", mapOf("rmsDb" to rmsdB))
      }

      override fun onBufferReceived(buffer: ByteArray?) {}

      override fun onEndOfSpeech() {
        sendEvent("onSpeechStateChanged", mapOf("state" to "ended"))
      }

      override fun onError(error: Int) {
        isListening = false
        teardownRecognizerLocked()
        sendEvent(
          "onSpeechError",
          mapOf(
            "code" to error,
            "message" to mapRecognitionError(error),
          ),
        )
      }

      override fun onResults(results: Bundle?) {
        isListening = false
        hasFinalResultForSession = true
        val matches = results?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)
        val scores = results?.getFloatArray(SpeechRecognizer.CONFIDENCE_SCORES)
        val bestText = matches?.firstOrNull()?.trim().orEmpty()
        val confidence = if (scores != null && scores.isNotEmpty()) scores[0].toDouble() else null
        teardownRecognizerLocked()
        sendEvent(
          "onSpeechFinalResult",
          mapOf(
            "text" to bestText,
            "confidence" to confidence,
          ),
        )
      }

      override fun onPartialResults(partialResults: Bundle?) {
        if (hasFinalResultForSession) return
        val partial = partialResults
          ?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)
          ?.firstOrNull()
          ?.trim()
          .orEmpty()
        if (partial.isNotEmpty()) {
          sendEvent("onSpeechPartialResult", mapOf("text" to partial))
        }
      }

      override fun onEvent(eventType: Int, params: Bundle?) {}
    }
  }

  private fun ensureTtsInitialized(ctx: Context, onReady: (Boolean) -> Unit) {
    ttsCancelledWhileInitializing = false
    if (ttsReady && tts != null) {
      onReady(true)
      return
    }
    ttsInitCallbacks.add(onReady)
    if (ttsInitializing) {
      return
    }
    ttsInitializing = true
    tts = TextToSpeech(ctx) { status ->
      mainHandler.post {
        ttsInitializing = false
        ttsReady = status == TextToSpeech.SUCCESS
        if (ttsReady) {
          tts?.setOnUtteranceProgressListener(object : UtteranceProgressListener() {
            override fun onStart(utteranceId: String?) {
              sendEvent("onOfflineTtsStart", mapOf("utteranceId" to (utteranceId ?: "")))
            }

            override fun onDone(utteranceId: String?) {
              abandonAudioFocus()
              sendEvent("onOfflineTtsDone", mapOf("utteranceId" to (utteranceId ?: "")))
            }

            @Deprecated("Deprecated in Java")
            override fun onError(utteranceId: String?) {
              abandonAudioFocus()
              sendEvent(
                "onOfflineTtsError",
                mapOf("utteranceId" to (utteranceId ?: ""), "message" to "Offline TTS playback failed."),
              )
            }

            override fun onError(utteranceId: String?, errorCode: Int) {
              abandonAudioFocus()
              sendEvent(
                "onOfflineTtsError",
                mapOf(
                  "utteranceId" to (utteranceId ?: ""),
                  "message" to "Offline TTS failed with code $errorCode.",
                ),
              )
            }
          })
        }
        val callbacks = ttsInitCallbacks.toList()
        ttsInitCallbacks.clear()
        if (!ttsCancelledWhileInitializing) {
          for (cb in callbacks) {
            cb(ttsReady && tts != null)
          }
        }
      }
    }
  }

  private fun dispatchTtsSpeak(
    utteranceId: String,
    text: String,
    rate: Float,
    languageTag: String,
  ) {
    val engine = tts ?: run {
      sendEvent(
        "onOfflineTtsError",
        mapOf("utteranceId" to utteranceId, "message" to "Offline TTS engine not ready."),
      )
      return
    }
    val requestedLocale = Locale.forLanguageTag(languageTag)
    val avail = engine.isLanguageAvailable(requestedLocale)
    engine.language =
      if (avail >= TextToSpeech.LANG_AVAILABLE) requestedLocale else Locale.US
    engine.setSpeechRate(rate)
    requestAudioFocus()
    val params = Bundle().apply {
      putString(TextToSpeech.Engine.KEY_PARAM_UTTERANCE_ID, utteranceId)
    }
    val result = engine.speak(text, TextToSpeech.QUEUE_FLUSH, params, utteranceId)
    if (result == TextToSpeech.ERROR) {
      abandonAudioFocus()
      sendEvent(
        "onOfflineTtsError",
        mapOf("utteranceId" to utteranceId, "message" to "Offline Android TTS failed to queue speech."),
      )
    }
  }

  private fun requestAudioFocus() {
    val ctx = appContext.reactContext ?: return
    val audioManager = ctx.getSystemService(Context.AUDIO_SERVICE) as? AudioManager ?: return
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      val attrs = AudioAttributes.Builder()
        .setUsage(AudioAttributes.USAGE_ASSISTANT)
        .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
        .build()
      val req = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK)
        .setAudioAttributes(attrs)
        .build()
      audioFocusRequest = req
      audioManager.requestAudioFocus(req)
    }
  }

  private fun abandonAudioFocus() {
    val ctx = appContext.reactContext ?: return
    val audioManager = ctx.getSystemService(Context.AUDIO_SERVICE) as? AudioManager ?: return
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      audioFocusRequest?.let { audioManager.abandonAudioFocusRequest(it) }
      audioFocusRequest = null
    }
  }

  private fun mapRecognitionError(code: Int): String = when (code) {
    SpeechRecognizer.ERROR_AUDIO -> "Audio recording error on microphone."
    SpeechRecognizer.ERROR_CLIENT -> "Speech recognition cancelled."
    SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS -> "Microphone permission was denied."
    SpeechRecognizer.ERROR_NETWORK, SpeechRecognizer.ERROR_NETWORK_TIMEOUT ->
      "Speech recognition needs an active network connection."
    SpeechRecognizer.ERROR_NO_MATCH -> "Didn't catch anything clear. Want to try again?"
    SpeechRecognizer.ERROR_RECOGNIZER_BUSY -> "Speech recognizer is busy. Wait a moment."
    SpeechRecognizer.ERROR_SERVER -> "Speech recognition service returned an error."
    SpeechRecognizer.ERROR_SPEECH_TIMEOUT -> "No speech detected."
    else -> "Speech recognition error ($code)."
  }
}
