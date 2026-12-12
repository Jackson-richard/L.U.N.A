import React from 'react';
import { fireEvent, render, waitFor } from '@testing-library/react-native';

import {
  BackendConfigurationError,
  normalizeBackendError,
  resolveBackendUrl,
} from '@/core/backendClient';
import {
  getActiveBackendBaseUrl,
  isValidBackendUrl,
  setRuntimeBackendUrlOverride,
} from '@/core/config';
import { validateEmailFormat, validatePasswordStrength } from '@/engines/auth/authService';
import { DEFAULT_VOICE_PREFERENCES } from '@/engines/preferences/preferencesRepository';
import { VoiceAudioCache, type AudioFileAdapter } from '@/engines/voice/audioCache';
import { LunaVoiceEngine } from '@/engines/voice/voiceEngine';
import { AccountAuthCard } from '@/features/auth/AccountAuthCard';
import { ActivityScreen } from '@/features/activity/ActivityScreen';
import { TasksProvider } from '@/features/tasks/TasksContext';
import { voiceNativeBridge } from '@/native/android/voiceNative';

jest.mock('@/engines/auth/authService', () => {
  const actual = jest.requireActual('@/engines/auth/authService');
  return {
    ...actual,
    authService: {
      isConfigured: true,
      subscribe: jest.fn(() => jest.fn()),
      getSession: jest.fn(async () => null),
      signInWithPassword: jest.fn(),
      signUpWithPassword: jest.fn(),
      signOut: jest.fn(async () => undefined),
      resendConfirmationEmail: jest.fn(async () => undefined),
    },
  };
});

jest.mock('@/engines/background/backgroundEngine', () => {
  const { getFallbackStatusReport } = jest.requireActual('../modules/luna-background');
  return {
    backgroundEngine: {
      initialize: jest.fn(async () => jest.fn()),
      subscribeStatus: jest.fn(() => jest.fn()),
      getNotificationPermissionStatus: jest.fn(async () => 'granted'),
      getHealthReport: jest.fn(async () => getFallbackStatusReport()),
      stopAllBackgroundActivity: jest.fn(async () => getFallbackStatusReport()),
    },
  };
});

jest.mock('@/engines/task/taskEngine', () => ({
  taskEngine: {
    listTasks: jest.fn(async () => []),
    syncDeadlineAndReminderStates: jest.fn(async () => undefined),
    getPrioritizedTasks: jest.fn(async () => []),
    getAnalyticsSummary: jest.fn(async () => ({
      daily: {
        completedToday: 0,
        pendingTotal: 0,
        overdueCount: 0,
        dueTodayCount: 0,
        completionRate: 0,
        plannedMinutesToday: 0,
        completedMinutesToday: 0,
      },
      weekly: { totalCompleted7d: 0, dailyBreakdown: [], categoryBreakdown: [], streakDays: 0 },
    })),
    getProgressSummary: jest.fn(async () => ({
      total: 0,
      completed: 0,
      pending: 0,
      overdue: 0,
      completionRate: 0,
    })),
  },
}));

jest.mock('@/engines/proactive/proactiveEngine', () => ({
  proactiveEngine: {
    initialize: jest.fn(async () => jest.fn()),
    setForegroundState: jest.fn(),
    syncDailyRituals: jest.fn(async () => null),
    evaluateProactiveCycle: jest.fn(async () => []),
    listRecentInterventions: jest.fn(async () => []),
  },
}));

jest.mock('@/engines/events/eventBus', () => ({
  domainEventBus: {
    listRecentEvents: jest.fn(async () => []),
    subscribe: jest.fn(() => jest.fn()),
  },
}));

jest.mock('@/engines/workflow/workflowEngine', () => ({
  workflowEngine: {
    initialize: jest.fn(async () => undefined),
    dispose: jest.fn(),
    subscribe: jest.fn(() => jest.fn()),
    listWorkflows: jest.fn(async () => []),
    listTemplates: jest.fn(async () => []),
    listSchedules: jest.fn(async () => []),
    getExecutionHistory: jest.fn(async () => []),
  },
}));

jest.mock('@/engines/preferences/preferencesRepository', () => {
  const actual = jest.requireActual('@/engines/preferences/preferencesRepository');
  return {
    ...actual,
    preferencesRepository: {
      getCustomBackendUrl: jest.fn(async () => null),
      getNotificationPreferences: jest.fn(async () => actual.DEFAULT_NOTIFICATION_PREFERENCES),
      getVoicePreferences: jest.fn(async () => actual.DEFAULT_VOICE_PREFERENCES),
      getProactivePreferences: jest.fn(async () => actual.DEFAULT_PROACTIVE_PREFERENCES),
      getBackgroundPreferences: jest.fn(async () => actual.DEFAULT_BACKGROUND_PREFERENCES),
    },
  };
});

jest.mock('expo-audio', () => ({
  createAudioPlayer: jest.fn(() => {
    const listeners: ((status: { didJustFinish?: boolean }) => void)[] = [];
    return {
      play: jest.fn(() => {
        setTimeout(() => listeners.forEach((cb) => cb({ didJustFinish: true })), 5);
      }),
      pause: jest.fn(),
      remove: jest.fn(),
      setPlaybackRate: jest.fn(),
      addListener: jest.fn((_ev: string, cb: (s: { didJustFinish?: boolean }) => void) => {
        listeners.push(cb);
        return { remove: jest.fn() };
      }),
    };
  }),
  setIsAudioActiveAsync: jest.fn(async () => undefined),
}));

jest.mock('@/native/android/voiceNative', () => ({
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
    speakOffline: jest.fn(async () => 'utt-1'),
    stopOfflineSpeaking: jest.fn(async () => true),
    addListener: jest.fn(() => ({ remove: jest.fn() })),
  },
}));

class InMemAudioAdapter implements AudioFileAdapter {
  async writeTempAudio(id: string, fmt: 'mp3' | 'wav' | 'opus'): Promise<string> {
    return `file:///mem/${id}.${fmt}`;
  }
  deleteFile(): void {}
  clearDirectory(): void {}
}

describe('Phase 10 Real-World Repairs & Companion Redesign', () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
    setRuntimeBackendUrlOverride(null);
    jest.clearAllMocks();
  });

  it('prevents MalformedURLException on invalid/empty backend URLs and normalizes raw Java errors', () => {
    expect(isValidBackendUrl('')).toBe(false);
    expect(isValidBackendUrl('/api/v1/cognitive/chat')).toBe(false);
    expect(isValidBackendUrl('https://luna-api.onrender.com')).toBe(true);

    setRuntimeBackendUrlOverride('https://luna-prod.onrender.com/');
    expect(getActiveBackendBaseUrl()).toBe('https://luna-prod.onrender.com');
    expect(resolveBackendUrl('/api/v1/cognitive/chat')).toBe(
      'https://luna-prod.onrender.com/api/v1/cognitive/chat',
    );

    const err = normalizeBackendError(
      new Error('java.net.MalformedURLException: no protocol: /api/v1/cognitive/chat'),
      'fallback',
    );
    expect(err).toBeInstanceOf(BackendConfigurationError);
    expect(err.message).not.toContain('java.net.MalformedURLException');
  });

  it('keeps generic Android TTS fallback opt-in so FRIDAY voice is never silently substituted', async () => {
    expect(DEFAULT_VOICE_PREFERENCES.offlineFallbackEnabled).toBe(false);
    setRuntimeBackendUrlOverride('https://luna-prod.onrender.com');

    const engine = new LunaVoiceEngine(new VoiceAudioCache(new InMemAudioAdapter(), 4));
    globalThis.fetch = jest.fn(async () => ({
      ok: false,
      status: 503,
      json: async () => ({ error: { code: 'VOICE_UNAVAILABLE', message: 'Fish Audio down' } }),
    })) as unknown as typeof fetch;

    await expect(engine.speakText('Testing FRIDAY voice.', DEFAULT_VOICE_PREFERENCES)).rejects.toThrow(
      'Fish Audio down',
    );
    expect(voiceNativeBridge.speakOffline).not.toHaveBeenCalled();

    // Valid MP3 bytes with Fish Audio FRIDAY headers populate live voice telemetry cleanly
    const mp3 = new Uint8Array(128);
    mp3[0] = 0x49;
    mp3[1] = 0x44;
    mp3[2] = 0x33; // ID3
    globalThis.fetch = jest.fn(async () => ({
      ok: true,
      status: 200,
      headers: {
        get: (h: string) => {
          if (h === 'X-Voice-Provider') return 'fish_audio';
          if (h === 'X-Voice-Id') return '5bbd039a382c483fa5f6a1fed89d0b2c';
          if (h === 'X-Voice-Model') return 's2.1-pro-free';
          if (h === 'X-Voice-TTFA-Ms') return '210';
          return null;
        },
      },
      arrayBuffer: async () => mp3.buffer,
    })) as unknown as typeof fetch;

    const okOutcome = await engine.speakText('Hello FRIDAY.', DEFAULT_VOICE_PREFERENCES);
    expect(okOutcome.metrics.usedOfflineFallback).toBe(false);
    const telemetry = engine.getTelemetry();
    expect(telemetry.activeProvider).toBe('fish_audio');
    expect(telemetry.voiceId).toBe('5bbd039a382c483fa5f6a1fed89d0b2c');
  });

  it('validates email/password and provides password visibility toggle in AccountAuthCard', async () => {
    expect(validateEmailFormat('bad-email')).toContain('valid email');
    expect(validateEmailFormat('user@luna.app')).toBeNull();
    expect(validatePasswordStrength('short', true)).toContain('at least 8 characters');
    expect(validatePasswordStrength('StrongPass1', true)).toBeNull();

    const { getByTestId, getByText } = await render(<AccountAuthCard />);

    const passwordInput = getByTestId('auth-password-input');
    expect(passwordInput.props.secureTextEntry).toBe(true);

    await fireEvent.press(getByTestId('auth-password-visibility-toggle'));
    expect(getByTestId('auth-password-input').props.secureTextEntry).toBe(false);

    await fireEvent.changeText(getByTestId('auth-email-input'), 'invalid');
    await fireEvent.press(getByTestId('auth-submit-button'));
    expect(getByText(/Enter a valid email address/i)).toBeTruthy();
  });

  it('switches cleanly between Tasks and Routines & Plans inside ActivityScreen', async () => {
    const { getByTestId, getByText } = await render(
      <TasksProvider>
        <ActivityScreen />
      </TasksProvider>,
    );

    await waitFor(() => {
      expect(getByText('Activity')).toBeTruthy();
      expect(getByTestId('activity-tab-tasks')).toBeTruthy();
      expect(getByTestId('activity-tab-plans')).toBeTruthy();
    });

    await fireEvent.press(getByTestId('activity-tab-plans'));
    await waitFor(() => {
      expect(getByText('Workflow Hub')).toBeTruthy();
    });
  });
});
