import { createAudioPlayer, setIsAudioActiveAsync, type AudioPlayer } from 'expo-audio';
import {
  buildBackendHeaders,
  normalizeBackendError,
  resolveBackendUrl,
} from '@/core/backendClient';
import { AppConfig } from '@/core/config';
import type {
  EngineModule,
  VoiceInteractionState,
  VoiceLatencyMetrics,
  VoicePreferences,
  VoiceRecognitionLocale,
} from '@/core/types';
import { DEFAULT_VOICE_PREFERENCES } from '@/engines/preferences/preferencesRepository';
import { voiceNativeBridge } from '@/native/android/voiceNative';
import { VoiceAudioCache } from './audioCache';
import { formatTextForSpeech } from './speechFormatter';

export interface BackendVoiceStatus {
  reachable: boolean;
  configured: boolean;
  status: 'ready' | 'unconfigured' | 'unavailable';
  provider: string;
  model: string;
  voiceId: string;
  voiceTitle?: string | null;
  error?: string;
}

export interface VoiceTelemetrySnapshot {
  activeProvider: 'fish_audio' | 'android_tts' | 'unverified';
  model: string;
  voiceId: string;
  voiceTitle: string | null;
  usedFallback: boolean;
  fallbackReason: string | null;
  lastTtfaMs: number | null;
  updatedAt: string | null;
}

function isValidMp3OrContainerBytes(bytes: Uint8Array): boolean {
  if (bytes.byteLength < 64) return false;
  // Reject accidental JSON/HTML error payloads cleanly
  if (bytes[0] === 0x7b /* { */ || bytes[0] === 0x3c /* < */) return false;
  const isId3 = bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33;
  const isMp3Sync = bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0;
  const isRiff =
    bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46;
  const isOgg =
    bytes[0] === 0x4f && bytes[1] === 0x67 && bytes[2] === 0x67 && bytes[3] === 0x53;
  return isId3 || isMp3Sync || isRiff || isOgg;
}

function sleepMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export interface SpeakOutcome {
  spokenText: string;
  interrupted: boolean;
  metrics: VoiceLatencyMetrics;
}

export interface ListeningCallbacks {
  locale?: VoiceRecognitionLocale;
  onPartialResult?: (text: string) => void;
  onRmsChanged?: (rmsDb: number) => void;
  onFinalResult?: (text: string) => void;
  onError?: (message: string) => void;
}

export class VoiceSynthesisError extends Error {
  constructor(
    message: string,
    public readonly statusCode: number,
    public readonly code: string,
  ) {
    super(message);
    this.name = 'VoiceSynthesisError';
  }
}

export interface IVoiceEngine extends EngineModule {
  getState(): VoiceInteractionState;
  getTelemetry?(): VoiceTelemetrySnapshot;
  subscribeState(listener: (state: VoiceInteractionState) => void): () => void;
  checkStatus(signal?: AbortSignal): Promise<BackendVoiceStatus>;
  speakText(
    rawText: string,
    preferences?: VoicePreferences,
    options?: { preview?: boolean; isToolConfirmed?: boolean },
  ): Promise<SpeakOutcome>;
  startListening(callbacks: ListeningCallbacks): Promise<void>;
  stopListening(): Promise<void>;
  interrupt(nextState?: VoiceInteractionState): Promise<void>;
  cleanup(): void;
}

async function parseVoiceError(response: Response): Promise<VoiceSynthesisError> {
  let code = `VOICE_HTTP_${response.status}`;
  let message = `Voice service failed (${response.status}).`;
  try {
    const json = (await response.json()) as {
      error?: { code?: string; message?: string };
      detail?: string;
    };
    if (json.error?.code) code = json.error.code;
    if (json.error?.message) {
      message = json.error.message;
    } else if (typeof json.detail === 'string') {
      message = json.detail;
    }
  } catch {
    // Keep generic HTTP message if body is non-JSON.
  }
  return new VoiceSynthesisError(message, response.status, code);
}

function summarizeFallbackReason(error: unknown): string {
  if (error instanceof VoiceSynthesisError) {
    if (error.statusCode === 402 || error.code === 'VOICE_CREDIT_EXHAUSTED') {
      return 'Fish Audio credit limit reached — using offline Android voice.';
    }
    if (error.statusCode === 429) {
      return 'Voice rate limit reached — using offline Android voice.';
    }
    if (error.statusCode === 503 || error.statusCode === 502) {
      return 'Fish Audio unavailable — using offline Android voice.';
    }
    if (error.statusCode === 504) {
      return 'Fish Audio timed out — using offline Android voice.';
    }
    return `${error.message} Using offline Android voice.`;
  }
  return 'Cloud voice unreachable — using offline Android voice.';
}

type EventSubscriptionLike = { remove(): void } | null;

export class LunaVoiceEngine implements IVoiceEngine {
  readonly id = 'voice' as const;
  readonly name = 'Voice Engine';
  readonly readiness = 'active_cloud' as const;
  readonly summary =
    'Android SpeechRecognizer input, Fish Audio custom voice synthesis, Expo Audio playback, and Android TextToSpeech offline fallback.';

  private state: VoiceInteractionState = 'IDLE';
  private readonly stateListeners = new Set<(state: VoiceInteractionState) => void>();
  private activeAbortController: AbortController | null = null;
  private activePlayer: AudioPlayer | null = null;
  private activePlaybackCanceller: (() => void) | null = null;
  private activeListeningSubs: EventSubscriptionLike[] = [];
  private activeOfflineTtsSubs: EventSubscriptionLike[] = [];
  private activeOfflineCanceller: (() => void) | null = null;
  private playbackSequenceId = 0;
  private telemetry: VoiceTelemetrySnapshot = {
    activeProvider: 'unverified',
    model: 'unknown',
    voiceId: '',
    voiceTitle: null,
    usedFallback: false,
    fallbackReason: null,
    lastTtfaMs: null,
    updatedAt: null,
  };

  constructor(private readonly audioCache: VoiceAudioCache = new VoiceAudioCache()) {}

  getState(): VoiceInteractionState {
    return this.state;
  }

  getTelemetry(): VoiceTelemetrySnapshot {
    return { ...this.telemetry };
  }

  subscribeState(listener: (state: VoiceInteractionState) => void): () => void {
    this.stateListeners.add(listener);
    return () => {
      this.stateListeners.delete(listener);
    };
  }

  setState(next: VoiceInteractionState): void {
    if (this.state === next) return;
    this.state = next;
    for (const listener of this.stateListeners) {
      listener(next);
    }
  }

  async checkStatus(signal?: AbortSignal): Promise<BackendVoiceStatus> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 7000);
    if (signal) {
      signal.addEventListener('abort', () => controller.abort(), { once: true });
    }

    try {
      const headers = await buildBackendHeaders();
      const response = await fetch(resolveBackendUrl('/api/v1/voice/status'), {
        method: 'GET',
        headers,
        signal: controller.signal,
      });
      if (!response.ok) {
        return {
          reachable: false,
          configured: false,
          status: 'unavailable',
          provider: 'fish_audio',
          model: 'unknown',
          voiceId: '',
          error: `Voice service returned HTTP ${response.status}`,
        };
      }
      const data = (await response.json()) as {
        status: 'ready' | 'unconfigured' | 'unavailable';
        configured: boolean;
        provider: string;
        model: string;
        voice_id: string;
        voice_title?: string | null;
        error?: string | null;
      };
      this.telemetry = {
        ...this.telemetry,
        activeProvider: data.status === 'ready' ? 'fish_audio' : this.telemetry.activeProvider,
        model: data.model || this.telemetry.model,
        voiceId: data.voice_id || this.telemetry.voiceId,
        voiceTitle: data.voice_title ?? this.telemetry.voiceTitle,
        updatedAt: new Date().toISOString(),
      };
      return {
        reachable: true,
        configured: data.configured,
        status: data.status,
        provider: data.provider,
        model: data.model,
        voiceId: data.voice_id,
        voiceTitle: data.voice_title,
        error: data.error ?? undefined,
      };
    } catch (error) {
      const normalized = normalizeBackendError(error, 'Cannot reach LUNA voice service.');
      return {
        reachable: false,
        configured: false,
        status: 'unavailable',
        provider: 'fish_audio',
        model: 'unknown',
        voiceId: '',
        error: normalized.message,
      };
    } finally {
      clearTimeout(timer);
    }
  }

  async speakText(
    rawText: string,
    preferences: VoicePreferences = DEFAULT_VOICE_PREFERENCES,
    options: { preview?: boolean; isToolConfirmed?: boolean } = {},
  ): Promise<SpeakOutcome> {
    if (options.isToolConfirmed === false) {
      throw new Error('Refusing to speak unconfirmed tool execution output.');
    }

    const spokenText = formatTextForSpeech(rawText);
    if (!spokenText) {
      this.setState('IDLE');
      return {
        spokenText: '',
        interrupted: false,
        metrics: { usedOfflineFallback: false },
      };
    }

    const seqId = ++this.playbackSequenceId;
    await this.stopPlaybackOnly();
    this.setState('SYNTHESIZING');

    const controller = new AbortController();
    this.activeAbortController = controller;
    const timeout = setTimeout(() => controller.abort(), AppConfig.voiceRequestTimeoutMs);
    const startedMs = Date.now();

    try {
      const endpoint = options.preview ? '/api/v1/voice/preview' : '/api/v1/voice/synthesize';
      const cacheKey = `${preferences.expressionStyle}|${preferences.speechSpeed.toFixed(2)}|${preferences.speechVolume.toFixed(1)}|${spokenText}`;

      let audioUri = options.preview ? null : this.audioCache.get(cacheKey);
      let ttfaMs: number | undefined;
      let headerProvider = 'fish_audio';
      let headerVoiceId = this.telemetry.voiceId;
      let headerModel = this.telemetry.model;

      if (!audioUri) {
        const headers = await buildBackendHeaders();
        const response = await fetch(resolveBackendUrl(endpoint), {
          method: 'POST',
          headers,
          body: JSON.stringify({
            text: spokenText,
            speed: preferences.speechSpeed,
            volume: preferences.speechVolume,
            format: 'mp3',
            stream: false,
            expression_style: preferences.expressionStyle,
          }),
          signal: controller.signal,
        });

        if (!response.ok) {
          throw await parseVoiceError(response);
        }

        const respProvider = response.headers.get('X-Voice-Provider');
        if (respProvider && respProvider !== 'fish_audio') {
          throw new VoiceSynthesisError(
            `Unexpected voice provider: ${respProvider}`,
            502,
            'VOICE_PROVIDER_MISMATCH',
          );
        }
        headerProvider = respProvider || 'fish_audio';
        headerVoiceId = response.headers.get('X-Voice-Id') || headerVoiceId;
        headerModel = response.headers.get('X-Voice-Model') || headerModel;

        const headerTtfa = Number(response.headers.get('X-Voice-TTFA-Ms') ?? '0');
        ttfaMs = headerTtfa > 0 ? headerTtfa : Date.now() - startedMs;

        const buffer = await response.arrayBuffer();
        const bytes = new Uint8Array(buffer);
        if (!isValidMp3OrContainerBytes(bytes)) {
          throw new VoiceSynthesisError(
            'Fish Audio returned empty or malformed audio.',
            502,
            'VOICE_INVALID_AUDIO',
          );
        }
        audioUri = await this.audioCache.put(cacheKey, 'mp3', bytes);
      } else {
        ttfaMs = 0;
      }

      if (seqId !== this.playbackSequenceId || controller.signal.aborted) {
        return {
          spokenText,
          interrupted: true,
          metrics: { synthesisTtfaMs: ttfaMs, usedOfflineFallback: false },
        };
      }

      this.telemetry = {
        ...this.telemetry,
        activeProvider: headerProvider === 'fish_audio' ? 'fish_audio' : 'unverified',
        model: headerModel,
        voiceId: headerVoiceId,
        usedFallback: false,
        fallbackReason: null,
        lastTtfaMs: ttfaMs ?? null,
        updatedAt: new Date().toISOString(),
      };

      this.setState('SPEAKING');
      const playStartMs = Date.now();
      await this.playAudioUri(audioUri, preferences.speechSpeed, seqId);
      const interrupted = seqId !== this.playbackSequenceId;
      // Guard physical speakerphone echo tail before continuous listening re-arms the microphone.
      if (!interrupted && !process.env.JEST_WORKER_ID) {
        await sleepMs(380);
      }
      if (!interrupted && seqId === this.playbackSequenceId && this.state === 'SPEAKING') {
        this.setState('IDLE');
      }
      return {
        spokenText,
        interrupted: interrupted || seqId !== this.playbackSequenceId,
        metrics: {
          synthesisTtfaMs: ttfaMs,
          playbackStartMs: playStartMs - startedMs,
          usedOfflineFallback: false,
        },
      };
    } catch (error) {
      if (seqId !== this.playbackSequenceId || controller.signal.aborted) {
        return {
          spokenText,
          interrupted: true,
          metrics: { usedOfflineFallback: false },
        };
      }

      const normalizedError = normalizeBackendError(error, 'Fish Audio voice request failed.');
      const fallbackReason = summarizeFallbackReason(normalizedError);
      if (preferences.offlineFallbackEnabled && voiceNativeBridge.isLunaVoiceNativeAvailable()) {
        try {
          this.telemetry = {
            ...this.telemetry,
            activeProvider: 'android_tts',
            usedFallback: true,
            fallbackReason,
            updatedAt: new Date().toISOString(),
          };
          this.setState('SPEAKING');
          const interrupted = await this.speakViaOfflineTts(spokenText, preferences, seqId);
          if (!interrupted && !process.env.JEST_WORKER_ID) {
            await sleepMs(380);
          }
          if (!interrupted && this.state === 'SPEAKING') {
            this.setState('IDLE');
          }
          return {
            spokenText,
            interrupted,
            metrics: {
              usedOfflineFallback: true,
              fallbackReason,
            },
          };
        } catch (offlineErr) {
          this.setState('ERROR');
          throw offlineErr;
        }
      }

      this.telemetry = {
        ...this.telemetry,
        activeProvider: 'unverified',
        usedFallback: false,
        fallbackReason: normalizedError.message,
        updatedAt: new Date().toISOString(),
      };
      this.setState('ERROR');
      throw normalizedError;
    } finally {
      clearTimeout(timeout);
      if (this.activeAbortController === controller) {
        this.activeAbortController = null;
      }
    }
  }

  private async playAudioUri(uri: string, speed: number, seqId: number): Promise<void> {
    await voiceNativeBridge.configurePlaybackAudioMode();
    await setIsAudioActiveAsync(true).catch(() => undefined);

    if (seqId !== this.playbackSequenceId) {
      return;
    }

    const player = createAudioPlayer({ uri });
    this.activePlayer = player;
    try {
      player.setPlaybackRate(Math.min(1.5, Math.max(0.7, speed)));
    } catch {
      // Ignore rate setting if platform rejects runtime playbackRate prior to load.
    }

    await new Promise<void>((resolve, reject) => {
      let settled = false;
      const finish = (err?: Error) => {
        if (settled) return;
        settled = true;
        clearTimeout(safetyTimeout);
        sub?.remove?.();
        this.activePlaybackCanceller = null;
        if (this.activePlayer === player) {
          this.activePlayer = null;
        }
        try {
          player.pause();
          player.remove();
        } catch {
          // Ignore teardown error after playback end.
        }
        void setIsAudioActiveAsync(false).catch(() => undefined);
        if (err) {
          reject(err);
        } else {
          resolve();
        }
      };

      const safetyTimeout = setTimeout(() => {
        finish();
      }, 90_000);

      this.activePlaybackCanceller = () => finish();

      const sub = player.addListener('playbackStatusUpdate', (status) => {
        if (status.didJustFinish) {
          finish();
        }
      });

      try {
        player.play();
      } catch (err) {
        finish(err instanceof Error ? err : new Error('Expo Audio failed to play clip.'));
      }
    });
  }

  private async speakViaOfflineTts(
    text: string,
    preferences: VoicePreferences,
    seqId: number,
  ): Promise<boolean> {
    this.clearOfflineTtsSubs();

    return new Promise<boolean>((resolve, reject) => {
      let settled = false;
      let targetUtteranceId = '';

      const done = (interrupted: boolean, err?: Error) => {
        if (settled) return;
        settled = true;
        clearTimeout(safetyTimer);
        this.clearOfflineTtsSubs();
        this.activeOfflineCanceller = null;
        if (err) {
          reject(err);
        } else {
          resolve(interrupted);
        }
      };

      const safetyTimer = setTimeout(() => done(false), 60_000);
      this.activeOfflineCanceller = () => done(true);

      const doneSub = voiceNativeBridge.addListener('onOfflineTtsDone', (ev) => {
        if (!targetUtteranceId || ev.utteranceId === targetUtteranceId) {
          done(seqId !== this.playbackSequenceId);
        }
      });
      const errSub = voiceNativeBridge.addListener('onOfflineTtsError', (ev) => {
        if (!targetUtteranceId || ev.utteranceId === targetUtteranceId) {
          done(false, new Error(ev.message ?? 'Offline Android TTS failed.'));
        }
      });
      this.activeOfflineTtsSubs.push(doneSub, errSub);

      voiceNativeBridge
        .speakOffline(text, preferences.speechSpeed, preferences.recognitionLocale)
        .then((id) => {
          targetUtteranceId = id;
          if (seqId !== this.playbackSequenceId) {
            void voiceNativeBridge.stopOfflineSpeaking();
            done(true);
          }
        })
        .catch((err) => {
          done(false, err instanceof Error ? err : new Error('Offline Android TTS failed.'));
        });
    });
  }

  async startListening(callbacks: ListeningCallbacks): Promise<void> {
    await this.interrupt();

    if (!voiceNativeBridge.isLunaVoiceNativeAvailable()) {
      this.setState('ERROR');
      const msg =
        'Android native speech recognition is not linked in this build. Use text input or install the Android development build.';
      callbacks.onError?.(msg);
      throw new Error(msg);
    }

    const granted = await voiceNativeBridge.ensureMicrophonePermission();
    if (!granted) {
      this.setState('ERROR');
      const msg = 'Microphone permission was denied. Enable mic access in Android settings or use text input.';
      callbacks.onError?.(msg);
      throw new Error(msg);
    }

    if (!voiceNativeBridge.isSpeechRecognitionAvailable()) {
      this.setState('ERROR');
      const msg = 'Android SpeechRecognizer service is unavailable on this device.';
      callbacks.onError?.(msg);
      throw new Error(msg);
    }

    this.clearListeningSubs();
    let finalDelivered = false;

    const partialSub = voiceNativeBridge.addListener('onSpeechPartialResult', (ev) => {
      if (ev.text) {
        callbacks.onPartialResult?.(ev.text);
      }
    });
    const rmsSub = voiceNativeBridge.addListener('onSpeechRmsChanged', (ev) => {
      callbacks.onRmsChanged?.(ev.rmsDb);
    });
    const stateSub = voiceNativeBridge.addListener('onSpeechStateChanged', (ev) => {
      if (ev.state === 'ended' && !finalDelivered && this.state === 'LISTENING') {
        this.setState('TRANSCRIBING');
      }
    });
    const finalSub = voiceNativeBridge.addListener('onSpeechFinalResult', (ev) => {
      finalDelivered = true;
      this.clearListeningSubs();
      const text = ev.text.trim();
      if (!text) {
        this.setState('IDLE');
        callbacks.onError?.("Didn't catch any speech. Tap the orb to try again.");
        return;
      }
      this.setState('TRANSCRIBING');
      callbacks.onFinalResult?.(text);
    });
    const errSub = voiceNativeBridge.addListener('onSpeechError', (ev) => {
      this.clearListeningSubs();
      if (this.state === 'INTERRUPTED') return;
      this.setState('ERROR');
      callbacks.onError?.(ev.message);
    });

    this.activeListeningSubs.push(partialSub, rmsSub, stateSub, finalSub, errSub);
    this.setState('LISTENING');
    try {
      await voiceNativeBridge.startListening(callbacks.locale ?? 'en-US');
    } catch (error) {
      this.clearListeningSubs();
      this.setState('ERROR');
      const msg = error instanceof Error ? error.message : 'Unable to start speech recognition.';
      callbacks.onError?.(msg);
      throw error;
    }
  }

  async stopListening(): Promise<void> {
    if (this.state === 'LISTENING') {
      this.setState('TRANSCRIBING');
    }
    await voiceNativeBridge.stopListening().catch(() => false);
  }

  async interrupt(nextState: VoiceInteractionState = 'INTERRUPTED'): Promise<void> {
    this.playbackSequenceId += 1;
    await this.stopPlaybackOnly();
    this.clearListeningSubs();
    await voiceNativeBridge.cancelListening().catch(() => false);
    this.setState(nextState);
  }

  private async stopPlaybackOnly(): Promise<void> {
    if (this.activeAbortController) {
      this.activeAbortController.abort();
      this.activeAbortController = null;
    }
    if (this.activePlaybackCanceller) {
      this.activePlaybackCanceller();
      this.activePlaybackCanceller = null;
    }
    if (this.activePlayer) {
      try {
        this.activePlayer.pause();
        this.activePlayer.remove();
      } catch {
        // Ignore cleanup failure.
      }
      this.activePlayer = null;
    }
    if (this.activeOfflineCanceller) {
      this.activeOfflineCanceller();
      this.activeOfflineCanceller = null;
    }
    this.clearOfflineTtsSubs();
    await voiceNativeBridge.stopOfflineSpeaking().catch(() => false);
    await setIsAudioActiveAsync(false).catch(() => undefined);
  }

  private clearListeningSubs(): void {
    for (const sub of this.activeListeningSubs) {
      sub?.remove();
    }
    this.activeListeningSubs = [];
  }

  private clearOfflineTtsSubs(): void {
    for (const sub of this.activeOfflineTtsSubs) {
      sub?.remove();
    }
    this.activeOfflineTtsSubs = [];
  }

  cleanup(): void {
    this.audioCache.clearAll();
    void this.interrupt('IDLE');
  }
}

export const voiceEngine = new LunaVoiceEngine();
