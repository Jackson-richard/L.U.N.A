package expo.modules.lunabackground

import android.annotation.SuppressLint
import android.content.Context
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.MediaRecorder
import android.media.audiofx.AcousticEchoCanceler
import android.media.audiofx.NoiseSuppressor
import kotlin.math.sqrt

/**
 * Pure Kotlin PCM16 energy/VAD helper so silent ambient frames skip ONNX wake-word inference
 * to conserve battery without retaining or writing raw audio.
 */
object PcmAudioMath {
  const val SAMPLE_RATE_HZ = 16000
  const val FRAME_SAMPLES = 1280 // 80ms frame expected by openWakeWord-compatible pipelines

  fun computeRmsNormalized(pcm: ShortArray, count: Int): Float {
    if (count <= 0) return 0f
    var sumSquares = 0.0
    for (i in 0 until count) {
      val s = pcm[i] / 32768.0
      sumSquares += s * s
    }
    return sqrt(sumSquares / count).toFloat()
  }

  fun toNormalizedFloats(pcm: ShortArray, count: Int, out: FloatArray): Int {
    val len = minOf(count, out.size)
    for (i in 0 until len) {
      out[i] = pcm[i] / 32768.0f
    }
    return len
  }
}

/**
 * Local memory-only PCM16 audio capture for wake-word evaluation.
 * Never persists raw audio to disk and immediately stops if microphone permission is revoked.
 */
class AudioCaptureManager(
  private val context: Context,
  private val onFrameReady: (pcmFrame: ShortArray, count: Int, rmsNormalized: Float) -> Unit,
  private val onPermissionLost: () -> Unit,
  private val onError: (String) -> Unit,
) {
  @Volatile
  private var capturing = false

  @Volatile
  private var mutedForActiveTurn = false

  private var captureThread: Thread? = null
  private var audioRecord: AudioRecord? = null
  private var echoCanceler: AcousticEchoCanceler? = null
  private var noiseSuppressor: NoiseSuppressor? = null

  @SuppressLint("MissingPermission")
  fun start(): Boolean {
    if (capturing) return true
    if (!PermissionManager.hasMicrophonePermission(context) ||
      PermissionManager.isMicrophoneSensorPrivacyBlocked(context)
    ) {
      onPermissionLost()
      return false
    }

    val minBufBytes = AudioRecord.getMinBufferSize(
      PcmAudioMath.SAMPLE_RATE_HZ,
      AudioFormat.CHANNEL_IN_MONO,
      AudioFormat.ENCODING_PCM_16BIT,
    )
    if (minBufBytes <= 0) {
      onError("Unsupported AudioRecord configuration on device.")
      return false
    }

    val bufferBytes = maxOf(minBufBytes * 2, PcmAudioMath.FRAME_SAMPLES * 2 * 4)
    val record = try {
      AudioRecord(
        MediaRecorder.AudioSource.VOICE_RECOGNITION,
        PcmAudioMath.SAMPLE_RATE_HZ,
        AudioFormat.CHANNEL_IN_MONO,
        AudioFormat.ENCODING_PCM_16BIT,
        bufferBytes,
      )
    } catch (ex: Exception) {
      onError(ex.message ?: "Unable to initialize AudioRecord.")
      return false
    }

    if (record.state != AudioRecord.STATE_INITIALIZED) {
      record.release()
      onError("AudioRecord failed to reach STATE_INITIALIZED.")
      return false
    }

    attachAudioEffects(record.audioSessionId)
    audioRecord = record
    capturing = true

    try {
      record.startRecording()
    } catch (ex: Exception) {
      stop()
      onError(ex.message ?: "Unable to start AudioRecord capture.")
      return false
    }

    val worker = Thread({
      val frame = ShortArray(PcmAudioMath.FRAME_SAMPLES)
      while (capturing) {
        if (!PermissionManager.hasMicrophonePermission(context)) {
          capturing = false
          onPermissionLost()
          break
        }
        val read = try {
          record.read(frame, 0, frame.size)
        } catch (_: Exception) {
          -1
        }
        if (read < 0) {
          if (capturing) {
            capturing = false
            onError("AudioRecord read interrupted ($read).")
          }
          break
        }
        if (read > 0 && !mutedForActiveTurn) {
          val rms = PcmAudioMath.computeRmsNormalized(frame, read)
          onFrameReady(frame, read, rms)
        }
      }
      frame.fill(0)
    }, "luna-wake-audio")
    worker.isDaemon = true
    captureThread = worker
    worker.start()
    return true
  }

  fun setMutedForTurn(muted: Boolean) {
    mutedForActiveTurn = muted
  }

  fun stop() {
    capturing = false
    mutedForActiveTurn = false
    try {
      audioRecord?.stop()
    } catch (_: Exception) {
      // ignore invalid stop state
    }
    releaseAudioEffects()
    try {
      audioRecord?.release()
    } catch (_: Exception) {
      // ignore release failures
    }
    audioRecord = null
    try {
      captureThread?.join(250)
    } catch (_: InterruptedException) {
      Thread.currentThread().interrupt()
    }
    captureThread = null
  }

  private fun attachAudioEffects(sessionId: Int) {
    try {
      if (AcousticEchoCanceler.isAvailable()) {
        echoCanceler = AcousticEchoCanceler.create(sessionId)?.apply { enabled = true }
      }
    } catch (_: Exception) {
      echoCanceler = null
    }
    try {
      if (NoiseSuppressor.isAvailable()) {
        noiseSuppressor = NoiseSuppressor.create(sessionId)?.apply { enabled = true }
      }
    } catch (_: Exception) {
      noiseSuppressor = null
    }
  }

  private fun releaseAudioEffects() {
    try {
      echoCanceler?.release()
    } catch (_: Exception) {
    }
    echoCanceler = null
    try {
      noiseSuppressor?.release()
    } catch (_: Exception) {
    }
    noiseSuppressor = null
  }
}
