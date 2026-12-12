import React from 'react';
import { fireEvent, render, waitFor } from '@testing-library/react-native';
import { router } from 'expo-router';

import type {
  BackgroundPreferences,
  ConversationTurn,
  CreateTaskInput,
  NotificationPreferences,
  ProactivePreferences,
  TaskFilter,
  TaskItem,
  VoicePreferences,
} from '@/core/types';
import { cognitiveEngine } from '@/engines/cognitive/cognitiveEngine';
import { DEFAULT_NOTIFICATION_PREFERENCES } from '@/engines/preferences/preferencesRepository';
import { taskEngine } from '@/engines/task/taskEngine';
import { voiceEngine } from '@/engines/voice/voiceEngine';
import { HomeDashboard } from '@/features/home/HomeDashboard';
import { LunaInteractionScreen } from '@/features/luna/LunaInteractionScreen';
import { MemoryScreen } from '@/features/memory/MemoryScreen';
import { SettingsScreen } from '@/features/settings/SettingsScreen';
import { TasksProvider } from '@/features/tasks/TasksContext';
import { TasksScreen } from '@/features/tasks/TasksScreen';
import { WorkflowScreen } from '@/features/workflow/WorkflowScreen';

jest.mock('@/engines/cognitive/conversationRepository', () => {
  let messages: ConversationTurn[] = [];
  let retention = 30;
  return {
    conversationRepository: {
      getOrCreateActiveConversation: jest.fn(async () => ({
        id: 'conv-mock-1',
        title: 'Companion Session',
        summary: null,
        retentionDays: retention,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      })),
      pruneExpiredMessages: jest.fn(async () => 0),
      listMessages: jest.fn(async () => [...messages]),
      appendMessage: jest.fn(async (_convId, input) => {
        const turn: ConversationTurn = {
          id: `msg-${messages.length + 1}`,
          conversationId: 'conv-mock-1',
          speaker: input.role === 'user' ? 'user' : 'luna',
          text: input.text,
          timestamp: new Date().toISOString(),
          simulated: false,
          model: input.model ?? null,
          toolSummary: input.toolSummary ?? null,
        };
        messages.push(turn);
        return turn;
      }),
      getContextWindow: jest.fn(async () => ({
        conversation: {
          id: 'conv-mock-1',
          title: 'Companion Session',
          summary: null,
          retentionDays: retention,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        },
        recentMessages: messages.map((m) => ({
          role: m.speaker === 'user' ? 'user' : 'assistant',
          text: m.text,
          timestamp: m.timestamp,
        })),
        summary: null,
      })),
      setRetentionDays: jest.fn(async (_id, days: number) => {
        retention = days;
      }),
      clearConversation: jest.fn(async () => {
        messages = [];
      }),
    },
  };
});

jest.mock('@/engines/cognitive/cognitiveEngine', () => ({
  cognitiveEngine: {
    id: 'cognitive',
    name: 'Cognitive Engine',
    readiness: 'active_cloud',
    summary: 'Mocked Cognitive Engine',
    checkStatus: jest.fn(async () => ({
      reachable: true,
      configured: true,
      model: 'gemini-2.5-flash',
    })),
    sendMessage: jest.fn(async () => ({
      status: 'completed',
      turnId: 'turn-mock-1',
      reply: 'Your priority focus is ready.',
      model: 'gemini-2.5-flash',
      executedTools: [{ toolName: 'get_daily_progress', success: true, summary: 'get daily progress: OK' }],
      pendingConfirmations: [],
      autoExecutedResults: [],
      hadTaskMutation: false,
    })),
    resolvePendingConfirmations: jest.fn(),
  },
}));

jest.mock('@/engines/auth/authService', () => ({
  authService: {
    isConfigured: true,
    subscribe: jest.fn(() => jest.fn()),
    getSession: jest.fn(async () => null),
    signInWithPassword: jest.fn(),
    signUpWithPassword: jest.fn(),
    signOut: jest.fn(async () => undefined),
  },
}));

jest.mock('@/engines/memory/memoryEngine', () => {
  const actualPrivacy = jest.requireActual('@/engines/memory/privacyClient');
  let prefs = { ...actualPrivacy.DEFAULT_MEMORY_PRIVACY_PREFERENCES };
  return {
    memoryEngine: {
      id: 'memory',
      name: 'Memory Engine',
      readiness: 'active_cloud',
      summary: 'Mocked Phase 6 Memory Engine',
      subscribe: jest.fn(() => jest.fn()),
      getCategorySummaries: jest.fn(async () => [
        {
          id: 'preferences',
          title: 'Personal Preferences',
          subtitle: 'Communication style, daily routines, and preferred reminders',
          icon: 'sliders',
          futureSource: 'Supabase pgvector · PREFERENCE',
          itemCount: 0,
        },
        {
          id: 'goals',
          title: 'Goals',
          subtitle: 'Long-term objectives, milestones, and active focus areas',
          icon: 'compass',
          futureSource: 'Supabase pgvector · GOAL',
          itemCount: 0,
        },
        {
          id: 'habits',
          title: 'Habits',
          subtitle: 'Recurring routines and behavioral cadence tracked over time',
          icon: 'repeat',
          futureSource: 'Memory + Proactive · PROCEDURAL',
          itemCount: 0,
        },
        {
          id: 'important_info',
          title: 'Important Information',
          subtitle: 'Pinned instructions, people, and durable reference facts',
          icon: 'bookmark',
          futureSource: 'Supabase pgvector · SEMANTIC / INSTRUCTION',
          itemCount: 0,
        },
        {
          id: 'conversation_memories',
          title: 'Conversation Memories',
          subtitle: 'Semantic summaries distilled from past voice and text interactions',
          icon: 'chatbubbles',
          futureSource: 'Supabase pgvector · EPISODIC',
          itemCount: 0,
        },
      ]),
      listMemories: jest.fn(async () => []),
      remember: jest.fn(),
      search: jest.fn(async () => ({
        results: [],
        usedVectorSearch: false,
        formattedContext: '',
      })),
      updateMemory: jest.fn(),
      forgetMemory: jest.fn(),
      deleteAllMemories: jest.fn(async () => 0),
      extractFromTurn: jest.fn(async () => []),
      syncNow: jest.fn(async () => ({
        syncedAt: null,
        pendingCount: 0,
        syncedFromCloud: false,
      })),
      getPendingSyncCount: jest.fn(async () => 0),
      getPrivacyPreferences: jest.fn(async () => prefs),
      updatePrivacyPreferences: jest.fn(async (patch) => {
        prefs = { ...prefs, ...patch };
        return prefs;
      }),
      exportMemoriesJson: jest.fn(async () => '{}'),
      getPromptContext: jest.fn(async () => ''),
    },
  };
});

jest.mock('@/engines/workflow/workflowEngine', () => ({
  workflowEngine: {
    id: 'workflow',
    name: 'Workflow Engine',
    readiness: 'active_cloud',
    summary: 'Mocked Phase 7 Workflow Engine',
    subscribe: jest.fn(() => jest.fn()),
    initialize: jest.fn(async () => undefined),
    dispose: jest.fn(),
    listWorkflows: jest.fn(async () => [
      {
        id: 'wf-mock-1',
        userId: 'guest',
        title: 'Exam Study Plan',
        objective: 'Prepare for distributed systems exam tomorrow',
        category: 'exam_preparation',
        priority: 'high',
        status: 'AWAITING_APPROVAL',
        planVersionHash: 'wfv-mock1',
        approvedVersionHash: null,
        requiresApproval: true,
        approvalReasons: ['Bulk task creation (2 tasks)'],
        previewSummary: 'Exam Study Plan: 2 step(s)',
        deadline: null,
        progressPercent: 0,
        currentStepId: null,
        failureReason: null,
        steps: [
          {
            id: 'wf-mock-1-step-1',
            workflowId: 'wf-mock-1',
            userId: 'guest',
            stepKey: 's1',
            stepOrder: 0,
            actionType: 'CREATE_TASK',
            title: 'Read Paxos notes',
            description: '',
            inputJson: { title: 'Read Paxos notes' },
            outputJson: null,
            status: 'PENDING',
            conditionIfStepSucceeded: null,
            idempotencyKey: 'wf-mock-1:s1:exec',
            requiresConfirmation: false,
            retryCount: 0,
            maxRetries: 2,
            timeoutMs: 10000,
            errorMessage: null,
            startedAt: null,
            completedAt: null,
            updatedAt: '2026-12-06T00:00:00.000Z',
          },
        ],
        dependencies: [],
        createdAt: '2026-12-06T00:00:00.000Z',
        updatedAt: '2026-12-06T00:00:00.000Z',
        startedAt: null,
        completedAt: null,
      },
    ]),
    getWorkflow: jest.fn(async () => null),
    createWorkflow: jest.fn(),
    createWorkflowFromTemplate: jest.fn(),
    approveWorkflow: jest.fn(async () => null),
    startWorkflow: jest.fn(async () => null),
    pauseWorkflow: jest.fn(async () => null),
    resumeWorkflow: jest.fn(async () => null),
    cancelWorkflow: jest.fn(async () => null),
    retryStep: jest.fn(async () => null),
    getWorkflowProgress: jest.fn(async () => null),
    getExecutionHistory: jest.fn(async () => []),
    listTemplates: jest.fn(async () => []),
    saveCustomTemplate: jest.fn(),
    deleteCustomTemplate: jest.fn(async () => true),
    scheduleWorkflow: jest.fn(),
    listSchedules: jest.fn(async () => []),
    getProactiveRecommendations: jest.fn(async () => []),
  },
}));

jest.mock('@/engines/events/eventBus', () => ({
  domainEventBus: {
    emit: jest.fn(async () => ({ event: null, duplicate: false })),
    listRecentEvents: jest.fn(async () => []),
    subscribe: jest.fn(() => jest.fn()),
    subscribeType: jest.fn(() => jest.fn()),
  },
}));

jest.mock('@/engines/preferences/preferencesRepository', () => {
  const actual = jest.requireActual('@/engines/preferences/preferencesRepository');
  let prefs: NotificationPreferences = { ...actual.DEFAULT_NOTIFICATION_PREFERENCES };
  let vPrefs: VoicePreferences = { ...actual.DEFAULT_VOICE_PREFERENCES };
  let pPrefs: ProactivePreferences = { ...actual.DEFAULT_PROACTIVE_PREFERENCES };
  let bgPrefs: BackgroundPreferences = { ...actual.DEFAULT_BACKGROUND_PREFERENCES };
  return {
    ...actual,
    preferencesRepository: {
      getNotificationPreferences: jest.fn(async () => prefs),
      updateNotificationPreferences: jest.fn(async (patch: Partial<NotificationPreferences>) => {
        prefs = { ...prefs, ...patch };
        return prefs;
      }),
      getVoicePreferences: jest.fn(async () => vPrefs),
      updateVoicePreferences: jest.fn(async (patch: Partial<VoicePreferences>) => {
        vPrefs = { ...vPrefs, ...patch };
        return vPrefs;
      }),
      getProactivePreferences: jest.fn(async () => pPrefs),
      updateProactivePreferences: jest.fn(async (patch: Partial<ProactivePreferences>) => {
        pPrefs = { ...pPrefs, ...patch };
        return pPrefs;
      }),
      getBackgroundPreferences: jest.fn(async () => bgPrefs),
      updateBackgroundPreferences: jest.fn(async (patch: Partial<BackgroundPreferences>) => {
        bgPrefs = { ...bgPrefs, ...patch };
        return bgPrefs;
      }),
    },
  };
});

jest.mock('@/engines/proactive/proactiveEngine', () => {
  const interventions: unknown[] = [];
  return {
    proactiveEngine: {
      id: 'proactive',
      name: 'Proactive Engine',
      readiness: 'active_cloud',
      summary: 'Mocked Phase 5 Proactive Engine',
      getLatestSuggestion: jest.fn((pendingCount: number) => ({
        id: 'mock-suggestion',
        title: pendingCount > 0 ? 'Focus Ready' : 'Runway Clear',
        message: 'Ready when you are.',
        category: 'focus',
        simulated: false,
        generatedAt: new Date().toISOString(),
      })),
      syncDailyRituals: jest.fn(async () => null),
      initialize: jest.fn(async () => jest.fn()),
      setForegroundState: jest.fn(),
      setVoiceConversationActive: jest.fn(),
      evaluateProactiveCycle: jest.fn(async () => []),
      triggerManualBriefing: jest.fn(async () => ({
        id: 'pint-manual-1',
        eventId: null,
        eventType: 'DAILY_BRIEFING_DUE',
        category: 'morning_briefing',
        taskId: null,
        priority: 'NORMAL',
        reason: 'User requested spoken morning briefing',
        message: 'Good morning!',
        channel: 'voice',
        status: 'delivered',
        dedupeKey: 'manual:1',
        userResponse: null,
        followUpStatus: 'none',
        usedAi: false,
        expiresAt: null,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      })),
      listRecentInterventions: jest.fn(async () => interventions),
      listActiveFollowUps: jest.fn(async () => []),
      dismissIntervention: jest.fn(async () => null),
      disableCategory: jest.fn(async (cat) => ({
        enabled: true,
        spontaneousVoiceEnabled: true,
        sleepScheduleEnabled: true,
        sleepStart: '23:00',
        sleepEnd: '06:30',
        reminderFrequencyMinutes: 60,
        followUpFrequencyMinutes: 90,
        maxDailyInterventions: 8,
        maxFollowUpsPerTask: 2,
        voiceVsNotification: 'balanced',
        personalityIntensity: 'balanced',
        languagePreference: 'auto',
        pausedUntil: null,
        disabledCategories: [cat],
      })),
      cancelTaskFollowUps: jest.fn(async () => undefined),
    },
  };
});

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

jest.mock('@/engines/voice/voiceEngine', () => ({
  voiceEngine: {
    id: 'voice',
    name: 'Voice Engine',
    readiness: 'active_cloud',
    summary: 'Mocked Phase 4 Voice Engine',
    getState: jest.fn(() => 'IDLE'),
    getTelemetry: jest.fn(() => ({
      activeProvider: 'fish_audio',
      model: 's2.1-pro-free',
      voiceId: '5bbd039a382c483fa5f6a1fed89d0b2c',
      voiceTitle: 'FRIDAY',
      usedFallback: false,
      fallbackReason: null,
      lastTtfaMs: 140,
      updatedAt: null,
    })),
    setState: jest.fn(),
    subscribeState: jest.fn(() => jest.fn()),
    checkStatus: jest.fn(async () => ({
      reachable: true,
      configured: true,
      status: 'ready',
      provider: 'fish_audio',
      model: 's2.1-pro-free',
      voiceId: '5bbd039a382c483fa5f6a1fed89d0b2c',
      voiceTitle: 'FRIDAY',
    })),
    speakText: jest.fn(async (rawText: string) => ({
      spokenText: rawText,
      interrupted: false,
      metrics: { synthesisTtfaMs: 140, playbackStartMs: 160, usedOfflineFallback: false },
    })),
    startListening: jest.fn(async () => undefined),
    stopListening: jest.fn(async () => undefined),
    interrupt: jest.fn(async () => undefined),
    cleanup: jest.fn(),
  },
}));

jest.mock('@/engines/background/backgroundEngine', () => {
  const { getFallbackStatusReport } = jest.requireActual('../modules/luna-background');
  const { DEFAULT_BACKGROUND_PREFERENCES } = jest.requireActual(
    '@/engines/preferences/preferencesRepository',
  );
  return {
    backgroundEngine: {
      id: 'background',
      name: 'Background Engine',
      readiness: 'active_local',
      summary: 'Mocked background engine',
      initialize: jest.fn(async () => jest.fn()),
      syncNotificationPreferences: jest.fn(async () => undefined),
      getNotificationPermissionStatus: jest.fn(async () => 'granted'),
      requestNotificationPermissions: jest.fn(async () => 'granted'),
      getBackgroundPreferences: jest.fn(async () => ({ ...DEFAULT_BACKGROUND_PREFERENCES })),
      updateBackgroundPreferences: jest.fn(async (patch: Record<string, unknown>) => ({
        preferences: { ...DEFAULT_BACKGROUND_PREFERENCES, ...patch },
        status: getFallbackStatusReport(),
        started: false,
      })),
      getHealthReport: jest.fn(async () => getFallbackStatusReport()),
      startBackgroundListening: jest.fn(async () => ({ started: false, reason: 'mocked' })),
      stopBackgroundListening: jest.fn(async () => true),
      stopAllBackgroundActivity: jest.fn(async () => getFallbackStatusReport()),
      triggerDiagnosticWakeTurn: jest.fn(async () => ({ handled: true, reason: 'completed' })),
      enqueueDeferredSync: jest.fn(async () => true),
      subscribeStatus: jest.fn(() => jest.fn()),
    },
  };
});

jest.mock('@/engines/task/taskEngine', () => {
  let store: TaskItem[] = [];
  return {
    taskEngine: {
      id: 'task',
      name: 'Task Engine',
      readiness: 'active_local',
      summary: 'Mocked local SQLite engine for component tests',
      listTasks: jest.fn(async (filter: TaskFilter = 'all') => {
        if (filter === 'all') return [...store];
        return store.filter((t) => t.status === filter);
      }),
      createTask: jest.fn(async (input: CreateTaskInput) => {
        const now = new Date().toISOString();
        const item: TaskItem = {
          id: `mock-${store.length + 1}`,
          title: input.title,
          notes: input.notes ?? null,
          category: input.category ?? 'general',
          priority: input.priority,
          status: 'pending',
          deadline: input.deadline ?? null,
          estimatedMinutes: input.estimatedMinutes ?? null,
          recurrenceRule: input.recurrenceRule ?? 'none',
          recurrenceInterval: input.recurrenceInterval ?? 1,
          reminderAt: input.reminderAt ?? null,
          snoozedUntil: null,
          reminderNotificationId: null,
          subtasks: [],
          createdAt: now,
          updatedAt: now,
          completedAt: null,
        };
        store = [item, ...store];
        return item;
      }),
      updateTask: jest.fn(async () => null),
      toggleTaskCompletion: jest.fn(async (id: string) => {
        store = store.map((t) =>
          t.id === id
            ? {
                ...t,
                status: t.status === 'pending' ? 'completed' : 'pending',
                completedAt: t.status === 'pending' ? new Date().toISOString() : null,
              }
            : t,
        );
        return store.find((t) => t.id === id) ?? null;
      }),
      reopenTask: jest.fn(async () => null),
      rescheduleTask: jest.fn(async () => null),
      deleteTask: jest.fn(async (id: string) => {
        store = store.filter((t) => t.id !== id);
        return true;
      }),
      addSubtask: jest.fn(async () => null),
      toggleSubtask: jest.fn(async () => null),
      deleteSubtask: jest.fn(async () => true),
      snoozeTaskReminder: jest.fn(async () => null),
      cancelTaskReminder: jest.fn(async () => null),
      syncDeadlineAndReminderStates: jest.fn(async () => undefined),
      resyncPendingTaskReminders: jest.fn(async () => undefined),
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
        total: store.length,
        completed: store.filter((t) => t.status === 'completed').length,
        pending: store.filter((t) => t.status === 'pending').length,
        overdue: 0,
        completionRate: 0,
      })),
    },
  };
});

jest.setTimeout(30000);

describe('L.U.N.A. Phase 3 Screens & Navigation', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('renders HomeDashboard with real progress and navigates to LUNA companion screen', async () => {
    const { getByTestId, getByText } = await render(
      <TasksProvider>
        <HomeDashboard />
      </TasksProvider>,
    );

    await waitFor(() => {
      expect(getByText("LUNA's Latest Suggestion")).toBeTruthy();
      expect(getByText('Daily & Weekly Progress')).toBeTruthy();
    });

    await fireEvent.press(getByTestId('home-quick-voice-button'));
    expect(router.push).toHaveBeenCalledWith('/luna');
  });

  it('creates with category/duration, toggles, and filters tasks in TasksScreen', async () => {
    const { getByTestId, getByText, queryByText } = await render(
      <TasksProvider>
        <TasksScreen />
      </TasksProvider>,
    );

    await waitFor(() => {
      expect(getByText('No local tasks created yet')).toBeTruthy();
    });

    await fireEvent.press(getByTestId('open-create-task-button'));
    await fireEvent.changeText(getByTestId('create-task-title-input'), 'Test Phase 3 Task');
    await fireEvent.press(getByTestId('category-chip-work'));
    await fireEvent.press(getByTestId('priority-chip-high'));
    await fireEvent.press(getByTestId('duration-chip-30'));
    await fireEvent.press(getByTestId('save-task-button'));

    await waitFor(() => {
      expect(taskEngine.createTask).toHaveBeenCalledWith(
        expect.objectContaining({
          title: 'Test Phase 3 Task',
          category: 'work',
          priority: 'high',
          estimatedMinutes: 30,
        }),
      );
      expect(getByText('Test Phase 3 Task')).toBeTruthy();
    });

    await fireEvent.press(getByTestId('task-toggle-mock-1'));

    await waitFor(() => {
      expect(queryByText('Test Phase 3 Task')).toBeNull();
    });

    await fireEvent.press(getByTestId('task-filter-completed'));
    expect(getByText('Test Phase 3 Task')).toBeTruthy();
  });

  it('connects LunaInteractionScreen to CognitiveEngine and VoiceEngine with active mic & Fish Audio speech', async () => {
    const { getByTestId, getByText } = await render(
      <TasksProvider>
        <LunaInteractionScreen />
      </TasksProvider>,
    );

    await waitFor(() => {
      expect(getByTestId('luna-connection-status')).toBeTruthy();
      expect(getByText('LUNA')).toBeTruthy();
    });

    expect(getByTestId('luna-mic-button').props.accessibilityState?.disabled).not.toBe(true);

    await fireEvent.changeText(getByTestId('luna-text-input'), 'How is my day looking?');
    await fireEvent.press(getByTestId('luna-send-button'));

    await waitFor(() => {
      expect(cognitiveEngine.sendMessage).toHaveBeenCalled();
      expect(voiceEngine.speakText).toHaveBeenCalled();
      expect(getByText('Your priority focus is ready.')).toBeTruthy();
      expect(getByText('get daily progress: OK')).toBeTruthy();
    });
  });

  it('renders all 5 empty-state categories in MemoryScreen', async () => {
    const { getByText } = await render(<MemoryScreen />);

    await waitFor(() => {
      expect(getByText('Personal Preferences')).toBeTruthy();
      expect(getByText('Goals')).toBeTruthy();
      expect(getByText('Habits')).toBeTruthy();
      expect(getByText('Important Information')).toBeTruthy();
      expect(getByText('Conversation Memories')).toBeTruthy();
    });
  });

  it('renders functional Notification, Quiet Hours, Voice & Memory Privacy settings', async () => {
    const { getByTestId, getByText, queryByText } = await render(
      <TasksProvider>
        <SettingsScreen />
      </TasksProvider>,
    );

    await waitFor(() => {
      expect(getByTestId('auth-form-box')).toBeTruthy();
      expect(getByText('Notification Preferences')).toBeTruthy();
      expect(getByText('Quiet Hours')).toBeTruthy();
      expect(getByText('Voice Preferences')).toBeTruthy();
      expect(getByText('Proactive Intelligence')).toBeTruthy();
      expect(getByText('Memory & Privacy Settings')).toBeTruthy();
      expect(getByText('Background Intelligence & Hands-Free')).toBeTruthy();
    });

    expect(queryByText('Unimplemented')).toBeNull();
    expect(DEFAULT_NOTIFICATION_PREFERENCES.remindersEnabled).toBe(true);
    await fireEvent(getByTestId('pref-quiet-hours-switch'), 'valueChange', false);
    await fireEvent(getByTestId('pref-proactive-enabled-switch'), 'valueChange', false);
    await fireEvent(getByTestId('pref-memory-explicit-only-switch'), 'valueChange', true);
    await fireEvent.press(getByTestId('bg-toggle-diagnostics-button'));
    expect(getByTestId('bg-diagnostics-panel')).toBeTruthy();
    await fireEvent.press(getByTestId('voice-preview-button'));
    expect(voiceEngine.speakText).toHaveBeenCalled();
  });

  it('navigates to /workflows from Home & Tasks and renders WorkflowScreen cleanly', async () => {
    const home = await render(
      <TasksProvider>
        <HomeDashboard />
      </TasksProvider>,
    );
    await waitFor(() => {
      expect(home.getByTestId('home-open-workflows-button')).toBeTruthy();
    });
    await fireEvent.press(home.getByTestId('home-open-workflows-button'));
    expect(router.push).toHaveBeenCalledWith('/workflows');

    const tasks = await render(
      <TasksProvider>
        <TasksScreen />
      </TasksProvider>,
    );
    await waitFor(() => {
      expect(tasks.getByTestId('tasks-open-workflows-button')).toBeTruthy();
    });
    await fireEvent.press(tasks.getByTestId('tasks-open-workflows-button'));
    expect(router.push).toHaveBeenCalledWith('/workflows');

    const wfScreen = await render(<WorkflowScreen />);
    await waitFor(() => {
      expect(wfScreen.getByText('Workflow Hub')).toBeTruthy();
      expect(wfScreen.getByTestId('workflow-tab-approvals')).toBeTruthy();
    });
    await fireEvent.press(wfScreen.getByTestId('workflow-tab-approvals'));
    expect(wfScreen.getByText('Exam Study Plan')).toBeTruthy();
  });
});
