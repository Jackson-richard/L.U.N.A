package expo.modules.lunabackground

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class Phase8BackgroundUnitTests {
  @Test
  fun fullHandsFreeStateMachineCycleAndRecovery() {
    var fakeNow = 10_000L
    val sm = HandsFreeStateMachine(wakeCooldownMs = 3500L) { fakeNow }

    assertEquals(HandsFreeState.DISABLED, sm.state)
    assertFalse(sm.canProcessWakeWord(isMutedOrRevoked = false))

    sm.markServiceRunning(true)
    assertTrue(sm.transition(HandsFreeState.STANDBY))
    assertTrue(sm.canProcessWakeWord(isMutedOrRevoked = false))

    assertTrue(sm.transition(HandsFreeState.WAKE_WORD_DETECTED))
    assertTrue(sm.transition(HandsFreeState.LISTENING))
    assertTrue(sm.transition(HandsFreeState.THINKING))
    assertTrue(sm.transition(HandsFreeState.SPEAKING))
    // Self-trigger lockout during speaking
    assertFalse(sm.canProcessWakeWord(isMutedOrRevoked = false))

    // Interrupt speaking -> return to standby
    assertTrue(sm.transition(HandsFreeState.INTERRUPTED))
    assertTrue(sm.transition(HandsFreeState.STANDBY))

    // Cooldown suppression immediately after wake word trigger
    fakeNow = 11_500L
    assertFalse(sm.canProcessWakeWord(isMutedOrRevoked = false))
    assertTrue(sm.falseTriggerSuppressedCount > 0)

    // Cooldown expires cleanly
    fakeNow = 14_000L
    assertTrue(sm.canProcessWakeWord(isMutedOrRevoked = false))
  }

  @Test
  fun permissionRevocationAndConversationTimeout() {
    val sm = HandsFreeStateMachine(wakeCooldownMs = 3500L) { 50_000L }
    sm.markServiceRunning(true)
    sm.transition(HandsFreeState.STANDBY)

    // Permission revoked blocks wake processing immediately
    assertFalse(sm.canProcessWakeWord(isMutedOrRevoked = true))

    // Conversation timeout returns LISTENING back to STANDBY safely
    assertTrue(sm.transition(HandsFreeState.WAKE_WORD_DETECTED))
    assertTrue(sm.transition(HandsFreeState.LISTENING))
    sm.recordConversationTimeout()
    assertEquals(HandsFreeState.STANDBY, sm.state)
    assertEquals(1, sm.conversationTimeoutCount)

    // Shutdown cleanly clears service state
    sm.resetAll()
    assertEquals(HandsFreeState.DISABLED, sm.state)
    assertFalse(sm.serviceRunning)
  }

  @Test
  fun pcmVadAndSensitivityThresholdBehavior() {
    val silent = ShortArray(PcmAudioMath.FRAME_SAMPLES) { 0 }
    val silentRms = PcmAudioMath.computeRmsNormalized(silent, silent.size)
    assertEquals(0f, silentRms, 0.0001f)
    assertFalse(WakeWordDecisionEvaluator.shouldRunInference(silentRms))

    val speechLike = ShortArray(PcmAudioMath.FRAME_SAMPLES) { idx ->
      if (idx % 2 == 0) 2400 else -2400
    }
    val speechRms = PcmAudioMath.computeRmsNormalized(speechLike, speechLike.size)
    assertTrue(WakeWordDecisionEvaluator.shouldRunInference(speechRms))

    val highSensThreshold = WakeWordDecisionEvaluator.sensitivityToThreshold(0.85f)
    val balancedThreshold = WakeWordDecisionEvaluator.sensitivityToThreshold(0.65f)
    val lowSensThreshold = WakeWordDecisionEvaluator.sensitivityToThreshold(0.40f)
    assertTrue(highSensThreshold < balancedThreshold)
    assertTrue(balancedThreshold < lowSensThreshold)
    assertEquals(0.70f, balancedThreshold, 0.01f)
  }

  @Test
  fun openWakeWordStreamBuffersDebounceAndModelStatusValidation() {
    val stream = OpenWakeWordStreamState(vadHangoverLimit = 2)
    val chunk = ShortArray(1280) { 1000 }
    val melWindow = stream.buildMelInputWindow(chunk, chunk.size)
    assertEquals(1760, melWindow.size)
    // Overlap starts zeroed, tail carries PCM16 float scale
    assertEquals(0f, melWindow[0], 0.001f)
    assertEquals(1000f, melWindow[480], 0.001f)

    // Verify mel scaling (v / 10 + 2) and embedding/classifier buffer sizes
    val rawMel = FloatArray(8 * 32) { 10f }
    stream.pushRawMelFrames(rawMel, 8)
    val embIn = stream.buildEmbeddingInputTensor()
    assertEquals(76 * 32, embIn.size)
    assertEquals(3.0f, embIn[embIn.size - 1], 0.001f)

    stream.pushEmbeddingVector(FloatArray(96) { 0.5f })
    val clfIn = stream.buildClassifierInputTensor()
    assertEquals(16 * 96, clfIn.size)

    // 2-frame debounce rejects isolated 1-frame spike, activates on 2nd frame
    assertFalse(stream.recordScoreAndCheckDebounce(0.92f, 0.70f))
    assertTrue(stream.recordScoreAndCheckDebounce(0.89f, 0.70f))

    // VAD hangover decrements cleanly and returns false on sustained silence
    assertTrue(stream.updateVadAndShouldInfer(0.05f))
    assertTrue(stream.updateVadAndShouldInfer(0.0f))
    assertTrue(stream.updateVadAndShouldInfer(0.0f))
    assertFalse(stream.updateVadAndShouldInfer(0.0f))

    // Model status evaluator rejects missing and invalid models cleanly
    val missing = WakeWordStatusEvaluator.resolveStatus(true, false, true, false, null)
    assertEquals("missing_custom_model", missing.first)
    assertFalse(missing.second)

    val invalid = WakeWordStatusEvaluator.resolveStatus(true, true, true, false, "Protobuf parsing failed")
    assertEquals("invalid_model", invalid.first)
    assertFalse(invalid.second)

    val ready = WakeWordStatusEvaluator.resolveStatus(true, true, true, true, null)
    assertEquals("ready", ready.first)
    assertTrue(ready.second)
  }

  @Test
  fun bootAndTimezoneAlarmRecoveryClassification() {
    val now = 1_700_000_000_000L
    assertEquals(
      BootAlarmDisposition.RESCHEDULE_FUTURE,
      AlarmPlanEvaluator.evaluateRecovery(now + 120_000L, now),
    )
    assertEquals(
      BootAlarmDisposition.DISPATCH_MISSED_RECENT,
      AlarmPlanEvaluator.evaluateRecovery(now - 30 * 60_000L, now),
    )
    assertEquals(
      BootAlarmDisposition.DROP_EXPIRED,
      AlarmPlanEvaluator.evaluateRecovery(now - (15L * 60 * 60 * 1000L), now),
    )
  }
}
