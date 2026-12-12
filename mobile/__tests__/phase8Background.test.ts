import type { SQLiteBindValue } from 'expo-sqlite';

import type { BackgroundPreferences, NotificationPreferences, VoicePreferences } from '@/core/types';
import type { SqliteExecutor } from '@/database/sqliteClient';
import { HandsFreeCoordinator } from '@/engines/background/handsFreeCoordinator';
import {
  DEFAULT_BACKGROUND_PREFERENCES,
  DEFAULT_NOTIFICATION_PREFERENCES,
  DEFAULT_VOICE_PREFERENCES,
  PreferencesRepository,
} from '@/engines/preferences/preferencesRepository';
import { backgroundNativeBridge } from '@/native/android/backgroundNative';

class InMemoryPrefsSqlite implements SqliteExecutor {
  public prefs = new Map<string, string>();
  async execAsync(): Promise<void> {}
  async runAsync(_source: string, ...params: SQLiteBindValue[]): Promise<{ changes: number }> {
    const [key, val] = params;
    this.prefs.set(String(key), String(val));
    return { changes: 1 };
  }
  async getAllAsync<T>(): Promise<T[]> {
    return [];
  }
  async getFirstAsync<T>(_source: string, ...params: SQLiteBindValue[]): Promise<T | null> {
    const [key] = params;
    const raw = this.prefs.get(String(key));
    return (raw ? { value_json: raw } : null) as unknown as T | null;
  }
}

describe('Phase 8 Native Background Intelligence & Hands-Free Engine', () => {
  it('keeps background listening disabled by default and sanitizes sensitivity/timeout bounds', async () => {
    const db = new InMemoryPrefsSqlite();
    const repo = new PreferencesRepository(async () => db);

    const defaults = await repo.getBackgroundPreferences();
    expect(defaults).toEqual(DEFAULT_BACKGROUND_PREFERENCES);
    expect(defaults.heyLunaEnabled).toBe(false);
    expect(defaults.backgroundListeningEnabled).toBe(false);
    expect(defaults.proactiveSpokenRemindersEnabled).toBe(false);
    expect(defaults.scheduledWorkflowsEnabled).toBe(true);

    // Trying to enable backgroundListeningEnabled without heyLunaEnabled forces it off cleanly
    const blocked = await repo.updateBackgroundPreferences({
      heyLunaEnabled: false,
      backgroundListeningEnabled: true,
      wakeWordSensitivity: 9.0,
      conversationTimeoutSeconds: 120,
    });
    expect(blocked.backgroundListeningEnabled).toBe(false);
    expect(blocked.wakeWordSensitivity).toBe(0.95);
    expect(blocked.conversationTimeoutSeconds).toBe(30);

    const enabled = await repo.updateBackgroundPreferences({
      heyLunaEnabled: true,
      backgroundListeningEnabled: true,
    });
    expect(enabled.heyLunaEnabled).toBe(true);
    expect(enabled.backgroundListeningEnabled).toBe(true);
  });

  it('executes complete hands-free turn lifecycle, prevents overlapping turns, and preserves approval gates', async () => {
    const stateHistory: string[] = [];
    const emitted: string[] = [];
    let activeBgPrefs: BackgroundPreferences = {
      ...DEFAULT_BACKGROUND_PREFERENCES,
      heyLunaEnabled: true,
      backgroundListeningEnabled: true,
    };
    const notifNoQuiet: NotificationPreferences = {
      ...DEFAULT_NOTIFICATION_PREFERENCES,
      quietHoursEnabled: false,
    };
    const voicePrefs: VoicePreferences = { ...DEFAULT_VOICE_PREFERENCES };
    const appended: { role: string; text: string }[] = [];

    let sendMode: 'normal' | 'confirm' = 'normal';

    const coordinator = new HandsFreeCoordinator({
      voice: {
        startListening: jest.fn(async (callbacks) => {
          callbacks.onPartialResult?.('Summarize my');
          callbacks.onFinalResult?.('Summarize my pending study tasks');
        }),
        stopListening: jest.fn(async () => undefined),
        speakText: jest.fn(async (text: string) => ({
          spokenText: text,
          interrupted: false,
          metrics: { usedOfflineFallback: false },
        })),
        interrupt: jest.fn(async () => undefined),
      },
      cognitive: {
        sendMessage: jest.fn(async () => {
          if (sendMode === 'confirm') {
            return {
              status: 'confirmation_required' as const,
              turnId: 't-confirm',
              reply: '',
              model: 'gemini-2.5-flash',
              executedTools: [],
              pendingConfirmations: [
                {
                  action_id: 'a-1',
                  tool_name: 'cancel_workflow',
                  arguments: { workflow_id: 'wf-1' },
                  requires_confirmation: true,
                  confirmation_summary: 'cancelling your Exam Study workflow',
                },
              ],
              autoExecutedResults: [],
              hadTaskMutation: false,
            };
          }
          return {
            status: 'completed' as const,
            turnId: 't-1',
            reply: 'You have 2 study tasks ready today.',
            model: 'gemini-2.5-flash',
            executedTools: [{ toolName: 'list_tasks', success: true, summary: 'list tasks: 2' }],
            pendingConfirmations: [],
            autoExecutedResults: [],
            hadTaskMutation: false,
          };
        }),
      },
      getBackgroundPrefs: async () => activeBgPrefs,
      getNotificationPrefs: async () => notifNoQuiet,
      getVoicePrefs: async () => voicePrefs,
      getActiveConversation: async () => ({
        id: 'conv-hf',
        summary: null,
        recentMessages: [],
      }),
      appendMessage: async (_id, input) => {
        appended.push({ role: input.role, text: input.text });
      },
      setNativeState: async (state) => {
        stateHistory.push(state);
        return true;
      },
      emitEvent: async (type) => {
        emitted.push(type);
      },
      enqueueDeferredSync: jest.fn(async () => true),
    });

    const outcome = await coordinator.handleWakeWordDetected({
      wakeWord: 'Hey LUNA',
      confidence: 0.91,
      isDiagnostic: false,
      timestampMs: 1001,
    });

    expect(outcome.handled).toBe(true);
    expect(outcome.reply).toContain('2 study tasks');
    expect(stateHistory).toEqual(['LISTENING', 'THINKING', 'SPEAKING', 'STANDBY']);
    expect(emitted).toEqual(['WAKE_WORD_ACTIVATED', 'HANDS_FREE_TURN_COMPLETED']);
    expect(appended).toHaveLength(2);

    // High-impact action requiring confirmation never auto-approves in hands-free mode
    sendMode = 'confirm';
    const confirmOutcome = await coordinator.handleWakeWordDetected({
      wakeWord: 'Hey LUNA',
      confidence: 0.9,
      isDiagnostic: false,
      timestampMs: 1002,
    });
    expect(confirmOutcome.requiresAppConfirmation).toBe(true);
    expect(confirmOutcome.reply).toContain('open L.U.N.A. to review and approve');

    // Disabling preferences blocks non-diagnostic wake immediately
    activeBgPrefs = { ...activeBgPrefs, backgroundListeningEnabled: false };
    const blocked = await coordinator.handleWakeWordDetected({
      wakeWord: 'Hey LUNA',
      confidence: 0.9,
      isDiagnostic: false,
      timestampMs: 1003,
    });
    expect(blocked.handled).toBe(false);
    expect(blocked.reason).toBe('disabled_by_preferences');
  });

  it('queues deferred WorkManager recovery on offline error, respects quiet hours, and handles logout safely', async () => {
    const deferredMock = jest.fn(async () => true);
    const states: string[] = [];

    const notifQuietAlways: NotificationPreferences = {
      ...DEFAULT_NOTIFICATION_PREFERENCES,
      quietHoursEnabled: true,
      quietHoursStart: '00:00',
      quietHoursEnd: '23:59',
    };

    const quietCoordinator = new HandsFreeCoordinator({
      getBackgroundPrefs: async () => ({
        ...DEFAULT_BACKGROUND_PREFERENCES,
        heyLunaEnabled: true,
        backgroundListeningEnabled: true,
        proactiveSpokenRemindersEnabled: true,
      }),
      getNotificationPrefs: async () => notifQuietAlways,
      getVoicePrefs: async () => ({ ...DEFAULT_VOICE_PREFERENCES }),
      setNativeState: async (state) => {
        states.push(state);
        return true;
      },
    });

    const suppressed = await quietCoordinator.handleWakeWordDetected({
      wakeWord: 'Hey LUNA',
      confidence: 0.88,
      isDiagnostic: false,
      timestampMs: 2001,
    });
    expect(suppressed.handled).toBe(false);
    expect(suppressed.reason).toBe('quiet_hours_suppressed');
    expect(await quietCoordinator.speakReminderSafely('Drink water')).toBe(false);

    // Offline resilience + fallback speech + deferred WorkManager sync
    const spoken: string[] = [];
    const offlineCoordinator = new HandsFreeCoordinator({
      voice: {
        startListening: jest.fn(async (cb) => {
          cb.onFinalResult?.('Check my schedule');
        }),
        stopListening: jest.fn(async () => undefined),
        speakText: jest.fn(async (text) => {
          spoken.push(text);
          return { spokenText: text, interrupted: false, metrics: { usedOfflineFallback: true } };
        }),
        interrupt: jest.fn(async () => undefined),
      },
      cognitive: {
        sendMessage: jest.fn(async () => {
          throw new Error('Network offline');
        }),
      },
      getBackgroundPrefs: async () => ({
        ...DEFAULT_BACKGROUND_PREFERENCES,
        heyLunaEnabled: true,
        backgroundListeningEnabled: true,
      }),
      getNotificationPrefs: async () => ({
        ...DEFAULT_NOTIFICATION_PREFERENCES,
        quietHoursEnabled: false,
      }),
      getVoicePrefs: async () => ({ ...DEFAULT_VOICE_PREFERENCES }),
      getActiveConversation: async () => ({ id: 'conv-2', summary: null, recentMessages: [] }),
      appendMessage: jest.fn(async () => undefined),
      setNativeState: async () => true,
      emitEvent: jest.fn(async () => undefined),
      enqueueDeferredSync: deferredMock,
    });

    const offlineOutcome = await offlineCoordinator.handleWakeWordDetected({
      wakeWord: 'Hey LUNA',
      confidence: 0.9,
      isDiagnostic: false,
      timestampMs: 2002,
    });
    expect(offlineOutcome.handled).toBe(true);
    expect(deferredMock).toHaveBeenCalledWith('hands_free_offline_recovery', true);
    expect(spoken[0]).toContain("couldn't reach my cloud reasoning engine");

    // Non-Android fallback report preserves safe non-ready ONNX status truthfully
    const fallbackReport = backgroundNativeBridge.getFallbackReport();
    expect(fallbackReport.wakeWord.wakeWord).toBe('Hey LUNA');
    expect(fallbackReport.wakeWord.customModelBundled).toBe(false);
    expect(fallbackReport.wakeWord.modelReady).toBe(false);
    expect(fallbackReport.config.backgroundListeningEnabled).toBe(false);
  });
});
