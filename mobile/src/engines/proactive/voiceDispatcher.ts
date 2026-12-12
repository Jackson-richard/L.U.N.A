import type { VoicePreferences } from '@/core/types';
import { voiceEngine, type IVoiceEngine } from '@/engines/voice/voiceEngine';

export interface VoiceDispatchResult {
  delivered: boolean;
  interrupted: boolean;
  usedOfflineFallback: boolean;
  error?: string;
}

export class VoiceDispatcher {
  constructor(private readonly voice: IVoiceEngine = voiceEngine) {}

  canSpeakNow(): boolean {
    return this.voice.getState() === 'IDLE';
  }

  async speakProactiveMessage(
    message: string,
    voicePreferences: VoicePreferences,
  ): Promise<VoiceDispatchResult> {
    if (!this.canSpeakNow()) {
      return {
        delivered: false,
        interrupted: false,
        usedOfflineFallback: false,
        error: `Skipped proactive voice while engine state is ${this.voice.getState()}.`,
      };
    }

    try {
      const outcome = await this.voice.speakText(message, voicePreferences);
      return {
        delivered: !outcome.interrupted && Boolean(outcome.spokenText),
        interrupted: outcome.interrupted,
        usedOfflineFallback: outcome.metrics.usedOfflineFallback,
      };
    } catch (err) {
      return {
        delivered: false,
        interrupted: false,
        usedOfflineFallback: false,
        error: err instanceof Error ? err.message : 'Proactive voice synthesis failed.',
      };
    }
  }
}
