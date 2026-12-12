import { createAudioPlayer, setIsAudioActiveAsync } from 'expo-audio';
import type { SQLiteBindValue } from 'expo-sqlite';

import type { SqliteExecutor } from '@/database/sqliteClient';
import {
  DEFAULT_VOICE_PREFERENCES,
  PreferencesRepository,
} from '@/engines/preferences/preferencesRepository';
import { VoiceAudioCache, type AudioFileAdapter } from '@/engines/voice/audioCache';
import { formatTextForSpeech } from '@/engines/voice/speechFormatter';
import { LunaVoiceEngine } from '@/engines/voice/voiceEngine';
import { voiceNativeBridge } from '@/native/android/voiceNative';

jest.mock('expo-audio', () => {
  const playbackListeners: ((status: { didJustFinish?: boolean }) => void)[] = [];
  const mockPlayer = {
    play: jest.fn(() => {
      setTimeout(() => {
        for (const listener of [...playbackListeners]) {
          listener({ didJustFinish: true });
        }
      }, 5);
    }),
    pause: jest.fn(),
    remove: jest.fn(),
    setPlaybackRate: jest.fn(),
    addListener: jest.fn((_event: string, cb: (status: { didJustFinish?: boolean }) => void) => {
      playbackListeners.push(cb);
      return {
        remove: jest.fn(() => {
          const idx = playbackListeners.indexOf(cb);
          if (idx >= 0) playbackListeners.splice(idx, 1);
        }),
      };
    }),
  };

  return {
    createAudioPlayer: jest.fn(() => mockPlayer),
    setIsAudioActiveAsync: jest.fn(async () => undefined),
    setAudioModeAsync: jest.fn(async () => undefined),
    getRecordingPermissionsAsync: jest.fn(async () => ({ granted: true })),
    requestRecordingPermissionsAsync: jest.fn(async () => ({ granted: true })),
    __mockPlayer: mockPlayer,
    __playbackListeners: playbackListeners,
  };
});

jest.mock('@/native/android/voiceNative', () => {
  const listeners = new Map<string, Set<(payload: Record<string, unknown>) => void>>();
  return {
    voiceNativeBridge: {
      isLunaVoiceNativeAvailable: jest.fn(() => true),
      isSpeechRecognitionAvailable: jest.fn(() => true),
      hasMicrophonePermission: jest.fn(() => true),
      getMicrophonePermissionStatus: jest.fn(async () => true),
      ensureMicrophonePermission: jest.fn(async () => true),
      configurePlaybackAudioMode: jest.fn(async () => undefined),
      startListening: jest.fn(async () => true),
      stopListening: jest.fn(async () => true),
      cancelListening: jest.fn(async () => true),
      speakOffline: jest.fn(async () => {
        setTimeout(() => {
          for (const cb of listeners.get('onOfflineTtsDone') ?? []) {
            cb({ utteranceId: 'utt-offline-1' });
          }
        }, 5);
        return 'utt-offline-1';
      }),
      stopOfflineSpeaking: jest.fn(async () => true),
      addListener: jest.fn((event: string, cb: (payload: Record<string, unknown>) => void) => {
        if (!listeners.has(event)) listeners.set(event, new Set());
        listeners.get(event)!.add(cb);
        return {
          remove: () => listeners.get(event)?.delete(cb),
        };
      }),
    },
    __emitNativeEvent: (event: string, payload: Record<string, unknown>) => {
      for (const cb of listeners.get(event) ?? []) {
        cb(payload);
      }
    },
  };
});

class InMemoryPrefsSqlite implements SqliteExecutor {
  public store = new Map<string, string>();
  async execAsync(): Promise<void> {}
  async runAsync(source: string, ...params: SQLiteBindValue[]): Promise<{ changes: number }> {
    if (source.includes('INSERT INTO preferences')) {
      this.store.set(String(params[0]), String(params[1]));
      return { changes: 1 };
    }
    return { changes: 0 };
  }
  async getFirstAsync<T>(_: string, ...params: SQLiteBindValue[]): Promise<T | null> {
    const val = this.store.get(String(params[0]));
    return val ? ({ value_json: val } as unknown as T) : null;
  }
  async getAllAsync<T>(): Promise<T[]> {
    return [];
  }
}

class MemoryAudioFileAdapter implements AudioFileAdapter {
  public files = new Map<string, Uint8Array>();
  public cleared = 0;

  async writeTempAudio(
    id: string,
    format: 'mp3' | 'wav' | 'opus',
    bytes: Uint8Array,
  ): Promise<string> {
    const uri = `file:///cache/luna-voice/${id}.${format}`;
    this.files.set(uri, bytes);
    return uri;
  }

  deleteFile(uri: string): void {
    this.files.delete(uri);
  }

  clearDirectory(): void {
    this.files.clear();
    this.cleared += 1;
  }
}

describe('Phase 4 Voice Engine', () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
    jest.clearAllMocks();
  });

  it('formats markdown and code blocks cleanly for natural speech delivery', () => {
    const raw = [
      '### Morning Briefing',
      '- Complete **sprint review** [details](https://example.com)',
      '```ts\nconst skip = true;\n```',
      'Check `task board` at https://luna.local today.',
    ].join('\n');

    const spoken = formatTextForSpeech(raw, 200);
    expect(spoken).not.toContain('###');
    expect(spoken).not.toContain('**');
    expect(spoken).not.toContain('const skip');
    expect(spoken).not.toContain('https://');
    expect(spoken).toContain('Morning Briefing');
    expect(spoken).toContain('Complete sprint review details');
    expect(spoken).toContain('Check task board');
  });

  it('enforces LRU eviction and temp file cleanup in VoiceAudioCache', async () => {
    const adapter = new MemoryAudioFileAdapter();
    const cache = new VoiceAudioCache(adapter, 2, 60_000);
    const bytes = new Uint8Array(128).fill(0xff);

    const uri1 = await cache.put('k1', 'mp3', bytes);
    const uri2 = await cache.put('k2', 'mp3', bytes);
    expect(cache.get('k1')).toBe(uri1);

    await cache.put('k3', 'mp3', bytes);
    // k2 was evicted after k1 access
    expect(cache.get('k2')).toBeNull();
    expect(adapter.files.has(uri2)).toBe(false);
    expect(cache.size()).toBe(2);

    cache.clearAll();
    expect(cache.size()).toBe(0);
    expect(adapter.cleared).toBe(1);
  });

  it('persists and clamps VoicePreferences in SQLite repository', async () => {
    const db = new InMemoryPrefsSqlite();
    const repo = new PreferencesRepository(async () => db);

    const initial = await repo.getVoicePreferences();
    expect(initial).toEqual(DEFAULT_VOICE_PREFERENCES);

    const updated = await repo.updateVoicePreferences({
      speechSpeed: 2.5,
      speechVolume: -25,
      expressionStyle: 'encouraging',
      continuousConversation: true,
      autoListenAfterReply: true,
      recognitionLocale: 'ta-IN',
    });

    expect(updated.speechSpeed).toBe(1.5);
    expect(updated.speechVolume).toBe(-10);
    expect(updated.expressionStyle).toBe('encouraging');
    expect(updated.continuousConversation).toBe(true);
    expect(updated.recognitionLocale).toBe('ta-IN');

    const reloaded = await repo.getVoicePreferences();
    expect(reloaded).toEqual(updated);
  });

  it('synthesizes Fish Audio speech, transitions 8 states cleanly, and plays via Expo Audio', async () => {
    const adapter = new MemoryAudioFileAdapter();
    const engine = new LunaVoiceEngine(new VoiceAudioCache(adapter, 6));
    const states: string[] = [];
    const unsub = engine.subscribeState((s) => states.push(s));

    const fakeMp3 = new Uint8Array(256);
    fakeMp3[0] = 0xff;
    fakeMp3[1] = 0xfb;

    globalThis.fetch = jest.fn(async () => ({
      ok: true,
      status: 200,
      headers: { get: (name: string) => (name === 'X-Voice-TTFA-Ms' ? '185' : null) },
      arrayBuffer: async () => fakeMp3.buffer,
    })) as unknown as typeof fetch;

    const outcome = await engine.speakText('Hello **Explorer**, ready for focus.', DEFAULT_VOICE_PREFERENCES);
    unsub();

    expect(outcome.interrupted).toBe(false);
    expect(outcome.metrics.usedOfflineFallback).toBe(false);
    expect(outcome.metrics.synthesisTtfaMs).toBe(185);
    expect(states).toEqual(['SYNTHESIZING', 'SPEAKING', 'IDLE']);
    expect(setIsAudioActiveAsync).toHaveBeenCalledWith(true);
    expect(createAudioPlayer).toHaveBeenCalled();

    engine.cleanup();
  });

  it('falls back to offline Android TTS with explicit notice on Fish Audio 402 credit exhaustion', async () => {
    const adapter = new MemoryAudioFileAdapter();
    const engine = new LunaVoiceEngine(new VoiceAudioCache(adapter, 6));

    globalThis.fetch = jest.fn(async () => ({
      ok: false,
      status: 402,
      json: async () => ({
        error: { code: 'VOICE_CREDIT_EXHAUSTED', message: 'Credits exhausted' },
      }),
    })) as unknown as typeof fetch;

    const outcome = await engine.speakText('Reminder: submit report.', {
      ...DEFAULT_VOICE_PREFERENCES,
      offlineFallbackEnabled: true,
    });

    expect(outcome.metrics.usedOfflineFallback).toBe(true);
    expect(outcome.metrics.fallbackReason).toContain('credit limit reached');
    expect(voiceNativeBridge.speakOffline).toHaveBeenCalledWith(
      'Reminder: submit report.',
      1.0,
      'en-US',
    );
  });

  it('refuses unconfirmed tool speech output and supports interruption', async () => {
    const adapter = new MemoryAudioFileAdapter();
    const engine = new LunaVoiceEngine(new VoiceAudioCache(adapter, 6));

    await expect(
      engine.speakText('Deleted all tasks', DEFAULT_VOICE_PREFERENCES, { isToolConfirmed: false }),
    ).rejects.toThrow('unconfirmed');

    await engine.interrupt();
    expect(engine.getState()).toBe('INTERRUPTED');
  });

  it('handles native listening callbacks and partial/final transcription transitions', async () => {
    const adapter = new MemoryAudioFileAdapter();
    const engine = new LunaVoiceEngine(new VoiceAudioCache(adapter, 6));
    const nativeMod = jest.requireMock('@/native/android/voiceNative') as {
      __emitNativeEvent: (event: string, payload: Record<string, unknown>) => void;
    };

    const partials: string[] = [];
    const finals: string[] = [];

    await engine.startListening({
      locale: 'en-US',
      onPartialResult: (text) => partials.push(text),
      onFinalResult: (text) => finals.push(text),
    });

    expect(engine.getState()).toBe('LISTENING');
    nativeMod.__emitNativeEvent('onSpeechPartialResult', { text: 'What is' });
    nativeMod.__emitNativeEvent('onSpeechStateChanged', { state: 'ended' });
    expect(engine.getState()).toBe('TRANSCRIBING');
    nativeMod.__emitNativeEvent('onSpeechFinalResult', { text: 'What is next on my list?' });

    expect(partials).toEqual(['What is']);
    expect(finals).toEqual(['What is next on my list?']);
  });
});
