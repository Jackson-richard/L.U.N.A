import React from 'react';
import { Text, View } from 'react-native';
import { fireEvent, render, waitFor } from '@testing-library/react-native';

import { LunaErrorBoundary } from '@/components/LunaErrorBoundary';
import { AppConfig, isLocalhostOrEmulatorUrl } from '@/core/config';
import { clearSanitizedLogs, getRecentSanitizedLogs, logger } from '@/core/logger';
import { DiagnosticsCard } from '@/features/settings/DiagnosticsCard';
import { VoiceOrb } from '@/features/luna/VoiceOrb';
import { TasksProvider } from '@/features/tasks/TasksContext';

jest.mock('@/engines/cognitive/cognitiveEngine', () => ({
  cognitiveEngine: {
    checkStatus: jest.fn(async () => ({
      reachable: true,
      configured: true,
      model: 'gemini-2.5-flash',
    })),
  },
}));

jest.mock('@/engines/voice/voiceEngine', () => ({
  voiceEngine: {
    getTelemetry: jest.fn(() => ({
      activeProvider: 'fish_audio',
      model: 's2.1-pro-free',
      voiceId: 'v1',
      voiceTitle: 'FRIDAY',
      usedFallback: false,
      fallbackReason: null,
      lastTtfaMs: 120,
      updatedAt: null,
    })),
    checkStatus: jest.fn(async () => ({
      reachable: true,
      configured: true,
      status: 'ready',
      provider: 'fish_audio',
      model: 's2.1-pro-free',
      voiceId: 'v1',
      voiceTitle: 'FRIDAY',
    })),
  },
}));

jest.mock('@/engines/memory/memoryEngine', () => ({
  memoryEngine: {
    getPendingSyncCount: jest.fn(async () => 2),
  },
}));

jest.mock('@/engines/auth/authService', () => ({
  authService: {
    isConfigured: true,
    subscribe: jest.fn(() => jest.fn()),
    getSession: jest.fn(async () => null),
  },
}));

jest.mock('@/engines/workflow/workflowEngine', () => ({
  workflowEngine: {
    initialize: jest.fn(async () => undefined),
    dispose: jest.fn(),
    listWorkflows: jest.fn(async () => []),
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

jest.mock('@/engines/task/taskEngine', () => ({
  taskEngine: {
    syncDeadlineAndReminderStates: jest.fn(async () => undefined),
    listTasks: jest.fn(async () => []),
  },
}));

jest.mock('@/engines/events/eventBus', () => ({
  domainEventBus: {
    listRecentEvents: jest.fn(async () => []),
    subscribe: jest.fn(() => jest.fn()),
  },
}));

jest.mock('@/engines/preferences/preferencesRepository', () => {
  const actual = jest.requireActual('@/engines/preferences/preferencesRepository');
  return {
    ...actual,
    preferencesRepository: {
      getNotificationPreferences: jest.fn(async () => actual.DEFAULT_NOTIFICATION_PREFERENCES),
      getVoicePreferences: jest.fn(async () => actual.DEFAULT_VOICE_PREFERENCES),
      getProactivePreferences: jest.fn(async () => actual.DEFAULT_PROACTIVE_PREFERENCES),
      getBackgroundPreferences: jest.fn(async () => actual.DEFAULT_BACKGROUND_PREFERENCES),
    },
  };
});

jest.mock('@/engines/background/backgroundEngine', () => {
  const { getFallbackStatusReport } = jest.requireActual('../modules/luna-background');
  return {
    backgroundEngine: {
      initialize: jest.fn(async () => jest.fn()),
      getNotificationPermissionStatus: jest.fn(async () => 'granted'),
      getHealthReport: jest.fn(async () => getFallbackStatusReport()),
      subscribeStatus: jest.fn(() => jest.fn()),
    },
  };
});

function CrashyChild({ getShouldCrash }: { getShouldCrash: () => boolean }) {
  if (getShouldCrash()) {
    throw new Error('Simulated render crash');
  }
  return <Text testID="recovered-child">Recovered OK</Text>;
}

describe('Phase 9 Production Readiness, Security & Diagnostics', () => {
  it('verifies AppConfig versioning, remote URL helpers, and credential log redaction', () => {
    expect(AppConfig.appVersion).toBe('1.0.0');
    expect(AppConfig.displayName).toBe('LUNA');
    expect(AppConfig.phase).toBe(10);
    expect(isLocalhostOrEmulatorUrl('http://10.0.2.2:8000')).toBe(true);
    expect(isLocalhostOrEmulatorUrl('http://localhost:8000')).toBe(true);
    expect(isLocalhostOrEmulatorUrl('https://luna-api.onrender.com')).toBe(false);

    clearSanitizedLogs();
    logger.warn('SecurityTest', 'Auth header Bearer supersecrettoken123 and sb_secret_xyz123456', {
      apiKey: 'secret-value-should-hide',
    });
    const logs = getRecentSanitizedLogs();
    expect(logs).toHaveLength(1);
    expect(logs[0].message).not.toContain('supersecrettoken123');
    expect(logs[0].message).not.toContain('sb_secret_xyz123456');
    expect(logs[0].meta?.apiKey).toBe('[REDACTED]');
  });

  it('captures unhandled UI exceptions in LunaErrorBoundary and recovers cleanly', async () => {
    const spyErr = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      let crash = true;
      const { getByTestId, getByText } = await render(
        <LunaErrorBoundary>
          <View>
            <CrashyChild getShouldCrash={() => crash} />
          </View>
        </LunaErrorBoundary>,
      );
      expect(getByText(/Interface paused to protect your data/i)).toBeTruthy();

      crash = false;
      await fireEvent.press(getByTestId('error-boundary-recover-button'));
      expect(getByTestId('recovered-child')).toBeTruthy();
    } finally {
      spyErr.mockRestore();
    }
  });

  it('renders DiagnosticsCard and probes live status cleanly', async () => {
    const { getByTestId, getByText } = await render(
      <TasksProvider>
        <DiagnosticsCard />
      </TasksProvider>,
    );

    await fireEvent.press(getByTestId('diagnostics-toggle-button'));
    await waitFor(() => {
      expect(getByTestId('system-diagnostics-panel')).toBeTruthy();
      expect(getByText(/LUNA v1\.0\.0/i)).toBeTruthy();
      expect(getByText(/Ready \(gemini-2\.5-flash\)/i)).toBeTruthy();
      expect(getByText(/2 pending/i)).toBeTruthy();
    });
  });

  it('renders the official LUNA holographic core artwork across VoiceOrb states', async () => {
    const { getByTestId, getByText, rerender } = await render(<VoiceOrb state="STANDBY" />);
    expect(getByTestId('luna-core-reference-image')).toBeTruthy();
    expect(getByText('Hey LUNA Standby')).toBeTruthy();

    await rerender(<VoiceOrb state="EXECUTING" />);
    expect(getByTestId('luna-core-reference-image')).toBeTruthy();
    expect(getByText('Executing Workflow')).toBeTruthy();

    await rerender(<VoiceOrb state="OFFLINE" compact />);
    expect(getByTestId('luna-core-reference-image')).toBeTruthy();
    expect(getByText('Local Mode (Offline)')).toBeTruthy();
  });
});
