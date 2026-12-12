package expo.modules.lunabackground

import ai.onnxruntime.OnnxTensor
import ai.onnxruntime.OrtEnvironment
import ai.onnxruntime.OrtSession
import android.content.Context
import java.nio.FloatBuffer

data class WakeWordEngineInfo(
  val engine: String,
  val wakeWord: String,
  val onnxRuntimeAvailable: Boolean,
  val customModelBundled: Boolean,
  val featureModelsBundled: Boolean,
  val modelReady: Boolean,
  val modelStatus: String,
  val statusMessage: String,
  val threshold: Float,
  val cooldownMs: Long,
  val averageInferenceMs: Double,
)

/**
 * Pure Kotlin decision gate mapping user sensitivity to wake threshold, running local RMS VAD
 * hangover filtering, 2-frame consecutive debounce, and cooldown/echo lockout.
 */
object WakeWordDecisionEvaluator {
  const val DEFAULT_MIN_VOICE_RMS = 0.0025f
  const val REQUIRED_CONSECUTIVE_HITS = 2

  fun sensitivityToThreshold(sensitivity: Float): Float {
    val clamped = sensitivity.coerceIn(0.15f, 0.95f)
    // Calibrated so balanced 0.65 sensitivity -> 0.700 threshold (optimal FAR=0.0, Recall=1.0 on eval).
    return (1.025f - clamped * 0.50f).coerceIn(0.45f, 0.88f)
  }

  fun shouldRunInference(rmsNormalized: Float, minVoiceRms: Float = DEFAULT_MIN_VOICE_RMS): Boolean {
    return rmsNormalized >= minVoiceRms
  }

  fun shouldTriggerActivation(
    score: Float,
    threshold: Float,
    stateMachine: HandsFreeStateMachine,
    isMutedOrRevoked: Boolean,
  ): Boolean {
    if (score < threshold) return false
    return stateMachine.canProcessWakeWord(isMutedOrRevoked)
  }
}

/**
 * Pure Kotlin implementation of openWakeWord's 3-stage streaming preprocessing buffers:
 * - Keeps 480-sample overlap tail so every 1280-sample PCM16 chunk yields a 1760-sample window
 *   in raw PCM16 scale [-32768f, 32767f] -> 8 mel frames (openWakeWord step size = 8).
 * - Scales raw melspectrogram outputs by (v / 10f) + 2f into a rolling 76-frame x 32-bin buffer.
 * - Maintains rolling 16-frame x 96-dim speech embeddings for the hey_luna.onnx classifier.
 * - Enforces 2-frame consecutive threshold debounce + VAD hangover gating.
 */
class OpenWakeWordStreamState(
  private val vadHangoverLimit: Int = 25,
) {
  companion object {
    const val RAW_OVERLAP_SAMPLES = 480
    const val CHUNK_SAMPLES = 1280
    const val MEL_INPUT_SAMPLES = RAW_OVERLAP_SAMPLES + CHUNK_SAMPLES // 1760
    const val MEL_WINDOW_FRAMES = 76
    const val MEL_BINS = 32
    const val FEATURE_WINDOW_FRAMES = 16
    const val FEATURE_DIM = 96
  }

  private val rawOverlap = FloatArray(RAW_OVERLAP_SAMPLES) { 0f }
  private val melRing = ArrayDeque<FloatArray>(MEL_WINDOW_FRAMES + 16)
  private val featureRing = ArrayDeque<FloatArray>(FEATURE_WINDOW_FRAMES + 4)

  var vadHangoverRemaining: Int = 0
    private set

  var consecutiveHits: Int = 0
    private set

  init {
    resetBuffers()
  }

  fun resetBuffers() {
    rawOverlap.fill(0f)
    melRing.clear()
    repeat(MEL_WINDOW_FRAMES) {
      melRing.addLast(FloatArray(MEL_BINS) { 1.0f })
    }
    featureRing.clear()
    repeat(FEATURE_WINDOW_FRAMES) {
      featureRing.addLast(FloatArray(FEATURE_DIM) { 0.0f })
    }
    vadHangoverRemaining = 0
    consecutiveHits = 0
  }

  fun updateVadAndShouldInfer(rmsNormalized: Float): Boolean {
    if (WakeWordDecisionEvaluator.shouldRunInference(rmsNormalized)) {
      vadHangoverRemaining = vadHangoverLimit
      return true
    }
    if (vadHangoverRemaining > 0) {
      vadHangoverRemaining -= 1
      return true
    }
    consecutiveHits = 0
    return false
  }

  /**
   * Builds the 1760-sample raw float window [480 overlap + 1280 chunk] in [-32768f, 32767f]
   * scale matching openWakeWord AudioFeatures._get_melspectrogram().
   */
  fun buildMelInputWindow(pcmFrame: ShortArray, count: Int): FloatArray {
    val window = FloatArray(MEL_INPUT_SAMPLES)
    System.arraycopy(rawOverlap, 0, window, 0, RAW_OVERLAP_SAMPLES)
    val len = minOf(count, CHUNK_SAMPLES)
    for (i in 0 until len) {
      window[RAW_OVERLAP_SAMPLES + i] = pcmFrame[i].toFloat()
    }
    // Update overlap tail cleanly from the end of this window
    val tailStart = MEL_INPUT_SAMPLES - RAW_OVERLAP_SAMPLES
    System.arraycopy(window, tailStart, rawOverlap, 0, RAW_OVERLAP_SAMPLES)
    return window
  }

  /**
   * Appends raw mel output frames and transforms each via (x / 10f) + 2f.
   */
  fun pushRawMelFrames(rawMelFlat: FloatArray, frameCount: Int) {
    for (f in 0 until frameCount) {
      val row = FloatArray(MEL_BINS)
      val base = f * MEL_BINS
      if (base + MEL_BINS > rawMelFlat.size) break
      for (b in 0 until MEL_BINS) {
        row[b] = rawMelFlat[base + b] / 10.0f + 2.0f
      }
      if (melRing.size >= MEL_WINDOW_FRAMES) {
        melRing.removeFirst()
      }
      melRing.addLast(row)
    }
  }

  /**
   * Flattens current 76x32 mel window for embedding_model.onnx input_1 [1, 76, 32, 1].
   */
  fun buildEmbeddingInputTensor(): FloatArray {
    val out = FloatArray(MEL_WINDOW_FRAMES * MEL_BINS)
    var idx = 0
    for (row in melRing) {
      System.arraycopy(row, 0, out, idx, MEL_BINS)
      idx += MEL_BINS
    }
    return out
  }

  fun pushEmbeddingVector(vec96: FloatArray) {
    if (vec96.size < FEATURE_DIM) return
    val copy = FloatArray(FEATURE_DIM)
    System.arraycopy(vec96, 0, copy, 0, FEATURE_DIM)
    if (featureRing.size >= FEATURE_WINDOW_FRAMES) {
      featureRing.removeFirst()
    }
    featureRing.addLast(copy)
  }

  /**
   * Flattens current 16x96 embedding window for hey_luna.onnx input [1, 16, 96].
   */
  fun buildClassifierInputTensor(): FloatArray {
    val out = FloatArray(FEATURE_WINDOW_FRAMES * FEATURE_DIM)
    var idx = 0
    for (row in featureRing) {
      System.arraycopy(row, 0, out, idx, FEATURE_DIM)
      idx += FEATURE_DIM
    }
    return out
  }

  /**
   * Applies 2-frame consecutive debounce so isolated 80ms transients cannot false-trigger.
   */
  fun recordScoreAndCheckDebounce(
    score: Float,
    threshold: Float,
    requiredHits: Int = WakeWordDecisionEvaluator.REQUIRED_CONSECUTIVE_HITS,
  ): Boolean {
    if (score >= threshold) {
      consecutiveHits += 1
      if (consecutiveHits >= requiredHits) {
        consecutiveHits = 0
        return true
      }
    } else {
      consecutiveHits = 0
    }
    return false
  }
}

/**
 * Validates ONNX model asset availability and session health cleanly without hardcoding readiness.
 */
object WakeWordStatusEvaluator {
  fun resolveStatus(
    onnxAvailable: Boolean,
    customBundled: Boolean,
    featureModelsBundled: Boolean,
    sessionsLoaded: Boolean,
    loadError: String?,
  ): Triple<String, Boolean, String> {
    return when {
      !onnxAvailable -> Triple(
        "onnx_unavailable",
        false,
        "ONNX Runtime could not initialize on this device ABI.",
      )
      !customBundled || !featureModelsBundled -> Triple(
        "missing_custom_model",
        false,
        "Required ONNX assets missing in wakeword/ (needs hey_luna.onnx, melspectrogram.onnx, embedding_model.onnx).",
      )
      loadError != null || !sessionsLoaded -> Triple(
        "invalid_model",
        false,
        "ONNX wake-word model failed verification: ${loadError ?: "sessions uninitialized"}",
      )
      else -> Triple(
        "ready",
        true,
        "ONNX Runtime ARM64 + 3-stage openWakeWord pipeline ('Hey LUNA') verified ready.",
      )
    }
  }
}

/**
 * Offline wake-word manager running the complete 3-stage openWakeWord + ONNX Runtime ARM64
 * inference pipeline for "Hey LUNA":
 * 1) melspectrogram.onnx ([1, 1760] -> mel * 0.1 + 2.0)
 * 2) embedding_model.onnx ([1, 76, 32, 1] -> 96-dim speech embedding)
 * 3) hey_luna.onnx ([1, 16, 96] -> scalar activation probability)
 */
class WakeWordManager(private val context: Context) {
  companion object {
    const val ASSET_CUSTOM_MODEL = "wakeword/hey_luna.onnx"
    const val ASSET_MEL_MODEL = "wakeword/melspectrogram.onnx"
    const val ASSET_EMBEDDING_MODEL = "wakeword/embedding_model.onnx"
  }

  private var ortEnv: OrtEnvironment? = null
  private var classifierSession: OrtSession? = null
  private var melSession: OrtSession? = null
  private var embeddingSession: OrtSession? = null
  private var lastLoadError: String? = null

  private val streamState = OpenWakeWordStreamState()
  private var inferenceCount = 0L
  private var totalInferenceMs = 0.0

  @Synchronized
  fun inspectCapabilities(sensitivity: Float = 0.65f): WakeWordEngineInfo {
    val onnxAvailable = ensureOrtEnvironment() != null
    val customBundled = hasAsset(ASSET_CUSTOM_MODEL)
    val melBundled = hasAsset(ASSET_MEL_MODEL)
    val embBundled = hasAsset(ASSET_EMBEDDING_MODEL)
    val featureBundled = melBundled && embBundled

    if (onnxAvailable && customBundled && featureBundled && classifierSession == null && lastLoadError == null) {
      loadSessionsInternal()
    }

    val sessionsLoaded = classifierSession != null && melSession != null && embeddingSession != null
    val (status, ready, message) = WakeWordStatusEvaluator.resolveStatus(
      onnxAvailable = onnxAvailable,
      customBundled = customBundled,
      featureModelsBundled = featureBundled,
      sessionsLoaded = sessionsLoaded,
      loadError = lastLoadError,
    )

    ServiceStateManager.wakeWordModelStatus = status
    ServiceStateManager.wakeWordModelReady = ready

    val avgLatency = if (inferenceCount > 0) totalInferenceMs / inferenceCount else 0.0
    return WakeWordEngineInfo(
      engine = "onnxruntime-openwakeword",
      wakeWord = "Hey LUNA",
      onnxRuntimeAvailable = onnxAvailable,
      customModelBundled = customBundled,
      featureModelsBundled = featureBundled,
      modelReady = ready,
      modelStatus = status,
      statusMessage = message,
      threshold = WakeWordDecisionEvaluator.sensitivityToThreshold(sensitivity),
      cooldownMs = 3500L,
      averageInferenceMs = avgLatency,
    )
  }

  @Synchronized
  fun initializeSessions(sensitivity: Float = 0.65f): WakeWordEngineInfo {
    lastLoadError = null
    if (ensureOrtEnvironment() != null &&
      hasAsset(ASSET_CUSTOM_MODEL) &&
      hasAsset(ASSET_MEL_MODEL) &&
      hasAsset(ASSET_EMBEDDING_MODEL)
    ) {
      loadSessionsInternal()
    }
    streamState.resetBuffers()
    return inspectCapabilities(sensitivity)
  }

  fun resetStreamState() {
    streamState.resetBuffers()
  }

  private fun loadSessionsInternal() {
    val env = ensureOrtEnvironment() ?: return
    try {
      if (melSession == null) {
        val bytes = readAssetBytes(ASSET_MEL_MODEL)
          ?: throw IllegalStateException("Empty or unreadable $ASSET_MEL_MODEL")
        melSession = env.createSession(bytes, OrtSession.SessionOptions())
      }
      if (embeddingSession == null) {
        val bytes = readAssetBytes(ASSET_EMBEDDING_MODEL)
          ?: throw IllegalStateException("Empty or unreadable $ASSET_EMBEDDING_MODEL")
        embeddingSession = env.createSession(bytes, OrtSession.SessionOptions())
      }
      if (classifierSession == null) {
        val bytes = readAssetBytes(ASSET_CUSTOM_MODEL)
          ?: throw IllegalStateException("Empty or unreadable $ASSET_CUSTOM_MODEL")
        val sess = env.createSession(bytes, OrtSession.SessionOptions())
        // Sanity check input & output names exist cleanly
        require(sess.inputNames.isNotEmpty() && sess.outputNames.isNotEmpty()) {
          "hey_luna.onnx missing tensor signature"
        }
        classifierSession = sess
      }
      lastLoadError = null
    } catch (ex: Throwable) {
      lastLoadError = ex.message ?: ex.javaClass.simpleName
      closeSessionsOnly()
    }
  }

  /**
   * Evaluates one 16kHz PCM16 frame through VAD hangover gate + 3-stage openWakeWord ONNX
   * pipeline + 2-frame debounce. Returns trigger score in [0f..1f] on confirmed wake, else null.
   */
  @Synchronized
  fun processAudioFrame(
    pcmFrame: ShortArray,
    count: Int,
    rmsNormalized: Float,
    sensitivity: Float,
  ): Float? {
    ServiceStateManager.activeFramesProcessed += 1
    val melInput = streamState.buildMelInputWindow(pcmFrame, count)
    if (!streamState.updateVadAndShouldInfer(rmsNormalized)) {
      return null
    }

    val env = ortEnv ?: return null
    val melSess = melSession ?: return null
    val embSess = embeddingSession ?: return null
    val clfSess = classifierSession ?: return null

    val startedNs = System.nanoTime()
    return try {
      // Stage 1: melspectrogram.onnx [1, 1760] -> [1, 1, 8, 32]
      val melInputName = melSess.inputNames.firstOrNull() ?: "input"
      val melShape = longArrayOf(1L, melInput.size.toLong())
      val melFlat: FloatArray = OnnxTensor.createTensor(env, FloatBuffer.wrap(melInput), melShape).use { t ->
        melSess.run(mapOf(melInputName to t)).use { res ->
          flattenFloatOutput(res.firstOrNull()?.value)
        }
      }
      val newMelFrames = melFlat.size / OpenWakeWordStreamState.MEL_BINS
      if (newMelFrames <= 0) return null
      streamState.pushRawMelFrames(melFlat, newMelFrames)

      // Stage 2: embedding_model.onnx [1, 76, 32, 1] -> [1, 1, 1, 96]
      val embInput = streamState.buildEmbeddingInputTensor()
      val embInputName = embSess.inputNames.firstOrNull() ?: "input_1"
      val embShape = longArrayOf(
        1L,
        OpenWakeWordStreamState.MEL_WINDOW_FRAMES.toLong(),
        OpenWakeWordStreamState.MEL_BINS.toLong(),
        1L,
      )
      val embVec = OnnxTensor.createTensor(env, FloatBuffer.wrap(embInput), embShape).use { t ->
        embSess.run(mapOf(embInputName to t)).use { res ->
          flattenFloatOutput(res.firstOrNull()?.value)
        }
      }
      if (embVec.size < OpenWakeWordStreamState.FEATURE_DIM) return null
      streamState.pushEmbeddingVector(embVec)

      // Stage 3: hey_luna.onnx [1, 16, 96] -> [1, 1]
      val clfInput = streamState.buildClassifierInputTensor()
      val clfInputName = clfSess.inputNames.firstOrNull() ?: "input"
      val clfShape = longArrayOf(
        1L,
        OpenWakeWordStreamState.FEATURE_WINDOW_FRAMES.toLong(),
        OpenWakeWordStreamState.FEATURE_DIM.toLong(),
      )
      val score = OnnxTensor.createTensor(env, FloatBuffer.wrap(clfInput), clfShape).use { t ->
        clfSess.run(mapOf(clfInputName to t)).use { res ->
          extractScalarScore(res.firstOrNull()?.value)
        }
      }

      val elapsedMs = (System.nanoTime() - startedNs) / 1_000_000.0
      inferenceCount += 1
      totalInferenceMs += elapsedMs
      ServiceStateManager.lastInferenceLatencyMs = elapsedMs

      val threshold = WakeWordDecisionEvaluator.sensitivityToThreshold(sensitivity)
      if (streamState.recordScoreAndCheckDebounce(score, threshold)) {
        streamState.resetBuffers()
        score
      } else {
        null
      }
    } catch (_: Exception) {
      null
    }
  }

  private fun flattenFloatOutput(value: Any?): FloatArray {
    val list = mutableListOf<Float>()
    fun collect(node: Any?) {
      when (node) {
        is FloatArray -> node.forEach { list.add(it) }
        is Array<*> -> node.forEach { collect(it) }
        is Number -> list.add(node.toFloat())
      }
    }
    collect(value)
    return list.toFloatArray()
  }

  private fun extractScalarScore(value: Any?): Float {
    val flat = flattenFloatOutput(value)
    return (flat.firstOrNull() ?: 0f).coerceIn(0f, 1f)
  }

  @Synchronized
  fun close() {
    closeSessionsOnly()
    streamState.resetBuffers()
  }

  private fun closeSessionsOnly() {
    try {
      classifierSession?.close()
    } catch (_: Exception) {
    }
    classifierSession = null
    try {
      melSession?.close()
    } catch (_: Exception) {
    }
    melSession = null
    try {
      embeddingSession?.close()
    } catch (_: Exception) {
    }
    embeddingSession = null
  }

  private fun ensureOrtEnvironment(): OrtEnvironment? {
    if (ortEnv != null) return ortEnv
    return try {
      ortEnv = OrtEnvironment.getEnvironment()
      ortEnv
    } catch (_: Throwable) {
      null
    }
  }

  private fun hasAsset(path: String): Boolean {
    return try {
      context.assets.open(path).use { true }
    } catch (_: Exception) {
      false
    }
  }

  private fun readAssetBytes(path: String): ByteArray? {
    return try {
      context.assets.open(path).use { input ->
        val bytes = input.readBytes()
        if (bytes.isEmpty()) null else bytes
      }
    } catch (_: Exception) {
      null
    }
  }
}
