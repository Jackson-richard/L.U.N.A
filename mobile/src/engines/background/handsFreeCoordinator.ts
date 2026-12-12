import { isWithinQuietHours } from '@/core/dateTime';
import { logger } from '@/core/logger';
import type {
  BackgroundPreferences,
  HandsFreeBackgroundState,
  NotificationPreferences,
  VoicePreferences,
} from '@/core/types';
import { cognitiveEngine, type ICognitiveEngine } from '@/engines/cognitive/cognitiveEngine';
import { conversationRepository } from '@/engines/cognitive/conversationRepository';
import { domainEventBus } from '@/engines/events/eventBus';
import { preferencesRepository } from '@/engines/preferences/preferencesRepository';
import { voiceEngine, type IVoiceEngine } from '@/engines/voice/voiceEngine';
import { backgroundNativeBridge } from '@/native/android/backgroundNative';
import type { WakeWordDetectedEvent } from '../../../modules/luna-background';

export interface HandsFreeTurnResult {
  handled: boolean;
  reason: string;
  transcript?: string;
  reply?: string;
  requiresAppConfirmation?: boolean;
}

export interface HandsFreeCoordinatorDeps {
  voice: Pick<IVoiceEngine, 'startListening' | 'stopListening' | 'speakText' | 'interrupt'>;
  cognitive: Pick<ICognitiveEngine, 'sendMessage'>;
  getBackgroundPrefs: () => Promise<BackgroundPreferences>;
  getNotificationPrefs: () => Promise<NotificationPreferences>;
  getVoicePrefs: () => Promise<VoicePreferences>;
  getActiveConversation: () => Promise<{
    id: string;
    summary: string | null;
    recentMessages: { role: 'user' | 'assistant'; text: string; timestamp?: string }[];
  }>;
  appendMessage: (
    convId: string,
    input: { role: 'user' | 'assistant'; text: string; model?: string | null; toolSummary?: string | null },
  ) => Promise<void>;
  setNativeState: (state: HandsFreeBackgroundState, reason?: string) => Promise<boolean>;
  emitEvent: (
    type: 'WAKE_WORD_ACTIVATED' | 'HANDS_FREE_TURN_COMPLETED',
    dedupeKey: string,
    payload: Record<string, unknown>,
  ) => Promise<void>;
  enqueueDeferredSync: (reason: string, requiresNetwork: boolean) => Promise<boolean>;
}

function defaultDeps(): HandsFreeCoordinatorDeps {
  return {
    voice: voiceEngine,
    cognitive: cognitiveEngine,
    getBackgroundPrefs: () => preferencesRepository.getBackgroundPreferences(),
    getNotificationPrefs: () => preferencesRepository.getNotificationPreferences(),
    getVoicePrefs: () => preferencesRepository.getVoicePreferences(),
    getActiveConversation: async () => {
      const conv = await conversationRepository.getOrCreateActiveConversation();
      const win = await conversationRepository.getContextWindow(conv.id);
      return {
        id: conv.id,
        summary: win.summary,
        recentMessages: win.recentMessages,
      };
    },
    appendMessage: async (convId, input) => {
      await conversationRepository.appendMessage(convId, input);
    },
    setNativeState: (state, reason) => backgroundNativeBridge.setConversationState(state, reason),
    emitEvent: async (type, dedupeKey, payload) => {
      await domainEventBus.emit({ type, dedupeKey, payload });
    },
    enqueueDeferredSync: (reason, requiresNetwork) =>
      backgroundNativeBridge.enqueueImmediateSync(reason, requiresNetwork),
  };
}

export class HandsFreeCoordinator {
  private readonly deps: HandsFreeCoordinatorDeps;
  private turnInFlight = false;
  private currentAbort: AbortController | null = null;
  private activeListenTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(deps: Partial<HandsFreeCoordinatorDeps> = {}) {
    this.deps = { ...defaultDeps(), ...deps };
  }

  isTurnInFlight(): boolean {
    return this.turnInFlight;
  }

  async handleWakeWordDetected(
    event: WakeWordDetectedEvent,
    onTasksMutated?: () => Promise<void> | void,
  ): Promise<HandsFreeTurnResult> {
    if (this.turnInFlight) {
      return { handled: false, reason: 'turn_in_progress' };
    }

    const [bgPrefs, notifPrefs, voicePrefs] = await Promise.all([
      this.deps.getBackgroundPrefs(),
      this.deps.getNotificationPrefs(),
      this.deps.getVoicePrefs(),
    ]);

    if (!event.isDiagnostic && (!bgPrefs.heyLunaEnabled || !bgPrefs.backgroundListeningEnabled)) {
      await this.deps.setNativeState('DISABLED', 'preferences_disabled');
      return { handled: false, reason: 'disabled_by_preferences' };
    }

    if (!event.isDiagnostic && isWithinQuietHours(new Date(), notifPrefs)) {
      await this.deps.setNativeState('PAUSED', 'quiet_hours_active');
      return { handled: false, reason: 'quiet_hours_suppressed' };
    }

    this.turnInFlight = true;
    const abort = new AbortController();
    this.currentAbort = abort;

    try {
      await this.deps.emitEvent('WAKE_WORD_ACTIVATED', `WAKE:${event.timestampMs}`, {
        confidence: event.confidence,
        isDiagnostic: event.isDiagnostic,
      });

      await this.deps.setNativeState('LISTENING', 'awaiting_user_speech');
      const transcript = await this.captureSpeechTurn(
        voicePrefs.recognitionLocale,
        bgPrefs.conversationTimeoutSeconds * 1000,
      );

      if (!transcript || !transcript.trim()) {
        await this.deps.setNativeState(
          bgPrefs.backgroundListeningEnabled ? 'STANDBY' : 'DISABLED',
          'empty_or_timeout',
        );
        return { handled: false, reason: 'speech_timeout_or_empty' };
      }

      if (abort.signal.aborted) {
        await this.deps.setNativeState('INTERRUPTED', 'cancelled');
        return { handled: false, reason: 'interrupted' };
      }

      await this.deps.setNativeState('THINKING', 'reasoning_turn');
      const conv = await this.deps.getActiveConversation();
      await this.deps.appendMessage(conv.id, { role: 'user', text: transcript });

      let replyText = '';
      let requiresConfirmation = false;
      let modelUsed: string | null = null;
      let toolSummary: string | null = null;

      try {
        const outcome = await this.deps.cognitive.sendMessage({
          conversationId: conv.id,
          message: transcript,
          languagePreference: 'auto',
          history: conv.recentMessages,
          summary: conv.summary,
          signal: abort.signal,
        });

        if (outcome.hadTaskMutation) {
          await onTasksMutated?.();
        }

        if (outcome.status === 'confirmation_required') {
          // Security invariant: never silently auto-approve high-impact workflows/deletions in hands-free mode.
          requiresConfirmation = true;
          const summary =
            outcome.pendingConfirmations[0]?.confirmation_summary ??
            'an action that requires your explicit approval';
          replyText = `Please open L.U.N.A. to review and approve ${summary}.`;
        } else {
          replyText = outcome.reply;
          modelUsed = outcome.model;
          toolSummary =
            outcome.executedTools.length > 0
              ? outcome.executedTools.map((t) => t.summary).join(' · ')
              : null;
        }
      } catch (err) {
        logger.warn('HandsFreeCoordinator', 'Cognitive turn failed during hands-free session', {
          message: err instanceof Error ? err.message : String(err),
        });
        await this.deps.enqueueDeferredSync('hands_free_offline_recovery', true);
        replyText =
          "I couldn't reach my cloud reasoning engine right now. Your request was noted locally.";
      }

      if (replyText.trim()) {
        await this.deps.appendMessage(conv.id, {
          role: 'assistant',
          text: replyText,
          model: modelUsed,
          toolSummary,
        });
      }

      if (voicePrefs.voiceOutputEnabled && replyText.trim()) {
        await this.deps.setNativeState('SPEAKING', 'tts_playback_echo_lockout');
        await this.deps.voice.speakText(replyText, voicePrefs);
      }

      await this.deps.emitEvent(
        'HANDS_FREE_TURN_COMPLETED',
        `HF_TURN:${event.timestampMs}`,
        {
          transcriptLength: transcript.length,
          requiresAppConfirmation: requiresConfirmation,
        },
      );

      await this.deps.setNativeState(
        bgPrefs.backgroundListeningEnabled ? 'STANDBY' : 'DISABLED',
        'turn_completed',
      );

      return {
        handled: true,
        reason: 'completed',
        transcript,
        reply: replyText,
        requiresAppConfirmation: requiresConfirmation,
      };
    } catch (err) {
      logger.error('HandsFreeCoordinator', 'Unexpected hands-free error', {
        message: err instanceof Error ? err.message : String(err),
      });
      await this.deps.setNativeState('ERROR', err instanceof Error ? err.message : 'Hands-free error');
      await this.deps.setNativeState(
        bgPrefs.backgroundListeningEnabled ? 'STANDBY' : 'DISABLED',
        'error_recovered',
      );
      return { handled: false, reason: 'error' };
    } finally {
      this.clearListenTimer();
      this.currentAbort = null;
      this.turnInFlight = false;
    }
  }

  async speakReminderSafely(text: string): Promise<boolean> {
    if (!text.trim() || this.turnInFlight) {
      return false;
    }
    const [bgPrefs, notifPrefs, voicePrefs] = await Promise.all([
      this.deps.getBackgroundPrefs(),
      this.deps.getNotificationPrefs(),
      this.deps.getVoicePrefs(),
    ]);
    if (!bgPrefs.proactiveSpokenRemindersEnabled || !voicePrefs.voiceOutputEnabled) {
      return false;
    }
    if (isWithinQuietHours(new Date(), notifPrefs)) {
      return false;
    }

    this.turnInFlight = true;
    try {
      await this.deps.setNativeState('SPEAKING', 'proactive_spoken_reminder');
      await this.deps.voice.speakText(text, voicePrefs);
      await this.deps.setNativeState(
        bgPrefs.backgroundListeningEnabled ? 'STANDBY' : 'DISABLED',
        'spoken_reminder_done',
      );
      return true;
    } finally {
      this.turnInFlight = false;
    }
  }

  async interruptActiveTurn(): Promise<void> {
    this.clearListenTimer();
    this.currentAbort?.abort();
    await this.deps.voice.stopListening().catch(() => undefined);
    await this.deps.voice.interrupt('INTERRUPTED').catch(() => undefined);
    await this.deps.setNativeState('INTERRUPTED', 'user_interrupted');
    const bgPrefs = await this.deps.getBackgroundPrefs().catch(() => null);
    await this.deps.setNativeState(
      bgPrefs?.backgroundListeningEnabled ? 'STANDBY' : 'DISABLED',
      'interrupt_restored',
    );
    this.turnInFlight = false;
  }

  dispose(): void {
    this.clearListenTimer();
    this.currentAbort?.abort();
    this.turnInFlight = false;
  }

  private clearListenTimer(): void {
    if (this.activeListenTimer !== null) {
      clearTimeout(this.activeListenTimer);
      this.activeListenTimer = null;
    }
  }

  private captureSpeechTurn(
    locale: VoicePreferences['recognitionLocale'],
    timeoutMs: number,
  ): Promise<string> {
    return new Promise<string>((resolve) => {
      let settled = false;
      let latestPartial = '';

      const finish = (text: string) => {
        if (settled) return;
        settled = true;
        this.clearListenTimer();
        void this.deps.voice.stopListening().catch(() => undefined);
        resolve(text.trim());
      };

      this.activeListenTimer = setTimeout(() => {
        finish(latestPartial);
      }, Math.max(5000, timeoutMs));

      void this.deps.voice
        .startListening({
          locale,
          onPartialResult: (partial) => {
            latestPartial = partial;
          },
          onFinalResult: (finalText) => {
            finish(finalText || latestPartial);
          },
          onError: () => {
            finish('');
          },
        })
        .catch(() => {
          finish('');
        });
    });
  }
}

export const handsFreeCoordinator = new HandsFreeCoordinator();
