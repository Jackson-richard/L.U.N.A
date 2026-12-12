import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from 'react';
import { AppState } from 'react-native';

import { isOverdueDeadline } from '@/core/dateTime';
import { logger } from '@/core/logger';
import type {
  BackgroundPreferences,
  CreateTaskInput,
  LunaDomainEvent,
  NotificationPreferences,
  PrioritizedTask,
  ProactiveCategoryKey,
  ProactiveInterventionRecord,
  ProactivePreferences,
  TaskAnalyticsSummary,
  TaskFilter,
  TaskItem,
  TaskProgressSummary,
  TaskSortMode,
  UpdateTaskInput,
  VoicePreferences,
} from '@/core/types';
import { backgroundEngine } from '@/engines/background/backgroundEngine';
import { domainEventBus } from '@/engines/events/eventBus';
import {
  DEFAULT_BACKGROUND_PREFERENCES,
  DEFAULT_NOTIFICATION_PREFERENCES,
  DEFAULT_PROACTIVE_PREFERENCES,
  DEFAULT_VOICE_PREFERENCES,
  preferencesRepository,
} from '@/engines/preferences/preferencesRepository';
import {
  backgroundNativeBridge,
  type NativeBackgroundStatusReport,
} from '@/native/android/backgroundNative';
import {
  proactiveEngine,
  type DailyRitualSummary,
} from '@/engines/proactive/proactiveEngine';
import { computeTaskAnalytics } from '@/engines/task/analytics';
import { prioritizeTasks } from '@/engines/task/prioritization';
import { taskEngine } from '@/engines/task/taskEngine';
import { workflowEngine } from '@/engines/workflow/workflowEngine';

interface TasksContextValue {
  tasks: TaskItem[];
  prioritizedTasks: PrioritizedTask[];
  analytics: TaskAnalyticsSummary;
  progress: TaskProgressSummary;
  preferences: NotificationPreferences;
  voicePreferences: VoicePreferences;
  proactivePreferences: ProactivePreferences;
  backgroundPreferences: BackgroundPreferences;
  backgroundHealth: NativeBackgroundStatusReport;
  dailyRitual: DailyRitualSummary | null;
  recentEvents: LunaDomainEvent[];
  proactiveInterventions: ProactiveInterventionRecord[];
  notificationPermission: 'granted' | 'denied' | 'undetermined';
  loading: boolean;
  error: string | null;
  refreshTasks: () => Promise<void>;
  createTask: (input: CreateTaskInput) => Promise<TaskItem>;
  updateTask: (id: string, patch: UpdateTaskInput) => Promise<TaskItem | null>;
  toggleTaskCompletion: (id: string) => Promise<void>;
  deleteTask: (id: string) => Promise<void>;
  addSubtask: (taskId: string, title: string) => Promise<void>;
  toggleSubtask: (subtaskId: string) => Promise<void>;
  deleteSubtask: (subtaskId: string) => Promise<void>;
  snoozeTaskReminder: (taskId: string, minutes: number) => Promise<void>;
  cancelTaskReminder: (taskId: string) => Promise<void>;
  updatePreferences: (patch: Partial<NotificationPreferences>) => Promise<NotificationPreferences>;
  updateVoicePreferences: (patch: Partial<VoicePreferences>) => Promise<VoicePreferences>;
  updateProactivePreferences: (patch: Partial<ProactivePreferences>) => Promise<ProactivePreferences>;
  updateBackgroundPreferences: (patch: Partial<BackgroundPreferences>) => Promise<BackgroundPreferences>;
  stopAllBackgroundActivity: () => Promise<void>;
  refreshBackgroundHealth: () => Promise<void>;
  dismissIntervention: (interventionId: string) => Promise<void>;
  disableProactiveCategory: (category: ProactiveCategoryKey) => Promise<void>;
  triggerManualBriefing: (kind: 'morning_briefing' | 'evening_review') => Promise<void>;
  requestNotificationPermissions: () => Promise<'granted' | 'denied' | 'undetermined'>;
  getFilteredTasks: (filter: TaskFilter, sortMode?: TaskSortMode) => TaskItem[];
}

const TasksContext = createContext<TasksContextValue | null>(null);

const PRIORITY_RANK = { critical: 0, high: 1, medium: 2, low: 3 } as const;

export function TasksProvider({ children }: { children: React.ReactNode }) {
  const [tasks, setTasks] = useState<TaskItem[]>([]);
  const [preferences, setPreferences] = useState<NotificationPreferences>(
    DEFAULT_NOTIFICATION_PREFERENCES,
  );
  const [voicePreferences, setVoicePreferences] = useState<VoicePreferences>(
    DEFAULT_VOICE_PREFERENCES,
  );
  const [proactivePreferences, setProactivePreferences] = useState<ProactivePreferences>(
    DEFAULT_PROACTIVE_PREFERENCES,
  );
  const [backgroundPreferences, setBackgroundPreferences] = useState<BackgroundPreferences>(
    DEFAULT_BACKGROUND_PREFERENCES,
  );
  const [backgroundHealth, setBackgroundHealth] = useState<NativeBackgroundStatusReport>(() =>
    backgroundNativeBridge.getFallbackReport(),
  );
  const [dailyRitual, setDailyRitual] = useState<DailyRitualSummary | null>(null);
  const [recentEvents, setRecentEvents] = useState<LunaDomainEvent[]>([]);
  const [proactiveInterventions, setProactiveInterventions] = useState<
    ProactiveInterventionRecord[]
  >([]);
  const [notificationPermission, setNotificationPermission] = useState<
    'granted' | 'denied' | 'undetermined'
  >('undetermined');
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);

  const loadSnapshot = useCallback(async () => {
    const now = new Date();
    const [prefs, vPrefs, pPrefs, bgPrefs, bgHealth] = await Promise.all([
      preferencesRepository.getNotificationPreferences(),
      preferencesRepository.getVoicePreferences(),
      preferencesRepository.getProactivePreferences(),
      preferencesRepository.getBackgroundPreferences(),
      backgroundEngine.getHealthReport(),
    ]);
    await taskEngine.syncDeadlineAndReminderStates(now);
    const loaded = await taskEngine.listTasks('all', 'smart', now);
    const prioritized = prioritizeTasks(loaded.filter((t) => t.status === 'pending'), now, prefs.deadlineLeadMinutes);
    const computedAnalytics = computeTaskAnalytics(loaded, now);
    const ritual = await proactiveEngine.syncDailyRituals(prefs, computedAnalytics, prioritized, now);
    await proactiveEngine.evaluateProactiveCycle({
      tasks: loaded,
      prioritized,
      analytics: computedAnalytics,
      notificationPrefs: prefs,
      proactivePrefs: pPrefs,
      now,
    });
    const [events, interventions, permStatus] = await Promise.all([
      domainEventBus.listRecentEvents(20),
      proactiveEngine.listRecentInterventions(15),
      backgroundEngine.getNotificationPermissionStatus(),
    ]);

    return {
      loaded,
      prefs,
      vPrefs,
      pPrefs,
      bgPrefs,
      bgHealth,
      ritual,
      events,
      interventions,
      permStatus,
    };
  }, []);

  const refreshTasks = useCallback(async () => {
    try {
      setError(null);
      const snapshot = await loadSnapshot();
      setTasks(snapshot.loaded);
      setPreferences(snapshot.prefs);
      setVoicePreferences(snapshot.vPrefs);
      setProactivePreferences(snapshot.pPrefs);
      setBackgroundPreferences(snapshot.bgPrefs);
      setBackgroundHealth(snapshot.bgHealth);
      setDailyRitual(snapshot.ritual);
      setRecentEvents(snapshot.events);
      setProactiveInterventions(snapshot.interventions);
      setNotificationPermission(snapshot.permStatus);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to load local tasks.';
      logger.error('TasksContext', 'Failed to refresh tasks', { message });
      setError(message);
    } finally {
      setLoading(false);
    }
  }, [loadSnapshot]);

  useEffect(() => {
    let active = true;
    let cleanupBackground: (() => void) | undefined;
    let cleanupProactive: (() => void) | undefined;
    const unsubBgStatus = backgroundEngine.subscribeStatus((report) => {
      if (active) {
        setBackgroundHealth(report);
      }
    });

    void (async () => {
      try {
        await preferencesRepository.getCustomBackendUrl?.()?.catch(() => null);
        proactiveEngine.setForegroundState(AppState.currentState === 'active');
        cleanupProactive = await proactiveEngine.initialize();
        void workflowEngine.initialize().catch(() => undefined);
        cleanupBackground = await backgroundEngine.initialize(async () => {
          if (active) {
            await refreshTasks();
          }
        });
        const snapshot = await loadSnapshot();
        if (active) {
          setTasks(snapshot.loaded);
          setPreferences(snapshot.prefs);
          setVoicePreferences(snapshot.vPrefs);
          setProactivePreferences(snapshot.pPrefs);
          setBackgroundPreferences(snapshot.bgPrefs);
          setBackgroundHealth(snapshot.bgHealth);
          setDailyRitual(snapshot.ritual);
          setRecentEvents(snapshot.events);
          setProactiveInterventions(snapshot.interventions);
          setNotificationPermission(snapshot.permStatus);
          setError(null);
        }
      } catch (err) {
        if (active) {
          const message = err instanceof Error ? err.message : 'Failed to load local tasks.';
          logger.error('TasksContext', 'Failed to initialize task state', { message });
          setError(message);
        }
      } finally {
        if (active) {
          setLoading(false);
        }
      }
    })();

    const appStateSub = AppState.addEventListener('change', (state) => {
      proactiveEngine.setForegroundState(state === 'active');
      if (state === 'active' && active) {
        void refreshTasks();
      }
    });

    return () => {
      active = false;
      cleanupBackground?.();
      cleanupProactive?.();
      unsubBgStatus();
      workflowEngine.dispose();
      appStateSub.remove();
    };
  }, [loadSnapshot, refreshTasks]);

  const createTask = useCallback(
    async (input: CreateTaskInput) => {
      const created = await taskEngine.createTask(input);
      await refreshTasks();
      return created;
    },
    [refreshTasks],
  );

  const updateTask = useCallback(
    async (id: string, patch: UpdateTaskInput) => {
      const updated = await taskEngine.updateTask(id, patch);
      await refreshTasks();
      return updated;
    },
    [refreshTasks],
  );

  const toggleTaskCompletion = useCallback(
    async (id: string) => {
      await taskEngine.toggleTaskCompletion(id);
      await refreshTasks();
    },
    [refreshTasks],
  );

  const deleteTask = useCallback(
    async (id: string) => {
      await taskEngine.deleteTask(id);
      await refreshTasks();
    },
    [refreshTasks],
  );

  const addSubtask = useCallback(
    async (taskId: string, title: string) => {
      await taskEngine.addSubtask(taskId, title);
      await refreshTasks();
    },
    [refreshTasks],
  );

  const toggleSubtask = useCallback(
    async (subtaskId: string) => {
      await taskEngine.toggleSubtask(subtaskId);
      await refreshTasks();
    },
    [refreshTasks],
  );

  const deleteSubtask = useCallback(
    async (subtaskId: string) => {
      await taskEngine.deleteSubtask(subtaskId);
      await refreshTasks();
    },
    [refreshTasks],
  );

  const snoozeTaskReminder = useCallback(
    async (taskId: string, minutes: number) => {
      await taskEngine.snoozeTaskReminder(taskId, minutes);
      await refreshTasks();
    },
    [refreshTasks],
  );

  const cancelTaskReminder = useCallback(
    async (taskId: string) => {
      await taskEngine.cancelTaskReminder(taskId);
      await refreshTasks();
    },
    [refreshTasks],
  );

  const updatePreferences = useCallback(
    async (patch: Partial<NotificationPreferences>) => {
      const next = await preferencesRepository.updateNotificationPreferences(patch);
      await backgroundEngine.syncNotificationPreferences(next);
      await taskEngine.resyncPendingTaskReminders(next);
      await refreshTasks();
      return next;
    },
    [refreshTasks],
  );

  const updateVoicePreferences = useCallback(async (patch: Partial<VoicePreferences>) => {
    const next = await preferencesRepository.updateVoicePreferences(patch);
    setVoicePreferences(next);
    return next;
  }, []);

  const updateProactivePreferences = useCallback(
    async (patch: Partial<ProactivePreferences>) => {
      const next = await preferencesRepository.updateProactivePreferences(patch);
      setProactivePreferences(next);
      return next;
    },
    [],
  );

  const updateBackgroundPreferences = useCallback(
    async (patch: Partial<BackgroundPreferences>) => {
      const outcome = await backgroundEngine.updateBackgroundPreferences(patch);
      setBackgroundPreferences(outcome.preferences);
      setBackgroundHealth(outcome.status);
      return outcome.preferences;
    },
    [],
  );

  const stopAllBackgroundActivity = useCallback(async () => {
    const status = await backgroundEngine.stopAllBackgroundActivity('user_emergency_stop');
    const latest = await backgroundEngine.getBackgroundPreferences();
    setBackgroundPreferences(latest);
    setBackgroundHealth(status);
  }, []);

  const refreshBackgroundHealth = useCallback(async () => {
    const status = await backgroundEngine.getHealthReport();
    setBackgroundHealth(status);
  }, []);

  const dismissIntervention = useCallback(
    async (interventionId: string) => {
      await proactiveEngine.dismissIntervention(interventionId);
      const latest = await proactiveEngine.listRecentInterventions(15);
      setProactiveInterventions(latest);
    },
    [],
  );

  const disableProactiveCategory = useCallback(
    async (category: ProactiveCategoryKey) => {
      const next = await proactiveEngine.disableCategory(category);
      setProactivePreferences(next);
    },
    [],
  );

  const triggerManualBriefing = useCallback(
    async (kind: 'morning_briefing' | 'evening_review') => {
      await proactiveEngine.triggerManualBriefing(kind);
      const latest = await proactiveEngine.listRecentInterventions(15);
      setProactiveInterventions(latest);
    },
    [],
  );

  const requestNotificationPermissions = useCallback(async () => {
    const status = await backgroundEngine.requestNotificationPermissions();
    setNotificationPermission(status);
    return status;
  }, []);

  const prioritizedTasks = useMemo(
    () =>
      prioritizeTasks(
        tasks.filter((t) => t.status === 'pending'),
        new Date(),
        preferences.deadlineLeadMinutes,
      ),
    [tasks, preferences.deadlineLeadMinutes],
  );

  const analytics = useMemo(() => computeTaskAnalytics(tasks), [tasks]);

  const progress = useMemo<TaskProgressSummary>(() => {
    const total = tasks.length;
    const completed = tasks.filter((t) => t.status === 'completed').length;
    const pending = total - completed;
    const overdue = tasks.filter((t) => isOverdueDeadline(t.deadline, t.status)).length;
    const completionRate = total > 0 ? Math.round((completed / total) * 100) : 0;
    return { total, completed, pending, overdue, completionRate };
  }, [tasks]);

  const getFilteredTasks = useCallback(
    (filter: TaskFilter, sortMode: TaskSortMode = 'smart') => {
      const now = new Date();
      let filtered: TaskItem[];
      if (filter === 'all') {
        filtered = tasks;
      } else if (filter === 'overdue') {
        filtered = tasks.filter((task) => isOverdueDeadline(task.deadline, task.status, now));
      } else {
        filtered = tasks.filter((task) => task.status === filter);
      }

      if (sortMode === 'smart') {
        return prioritizeTasks(filtered, now, preferences.deadlineLeadMinutes).map(
          (item) => item.task,
        );
      }

      if (sortMode === 'deadline') {
        return [...filtered].sort((a, b) => {
          if (a.status !== b.status) return a.status === 'pending' ? -1 : 1;
          if (a.deadline && b.deadline) {
            return new Date(a.deadline).getTime() - new Date(b.deadline).getTime();
          }
          if (a.deadline) return -1;
          if (b.deadline) return 1;
          return PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority];
        });
      }

      return [...filtered].sort((a, b) => {
        if (a.status !== b.status) return a.status === 'pending' ? -1 : 1;
        const pDiff = PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority];
        if (pDiff !== 0) return pDiff;
        if (a.deadline && b.deadline) {
          return new Date(a.deadline).getTime() - new Date(b.deadline).getTime();
        }
        if (a.deadline) return -1;
        if (b.deadline) return 1;
        return b.createdAt.localeCompare(a.createdAt);
      });
    },
    [tasks, preferences.deadlineLeadMinutes],
  );

  const value = useMemo<TasksContextValue>(
    () => ({
      tasks,
      prioritizedTasks,
      analytics,
      progress,
      preferences,
      voicePreferences,
      proactivePreferences,
      backgroundPreferences,
      backgroundHealth,
      dailyRitual,
      recentEvents,
      proactiveInterventions,
      notificationPermission,
      loading,
      error,
      refreshTasks,
      createTask,
      updateTask,
      toggleTaskCompletion,
      deleteTask,
      addSubtask,
      toggleSubtask,
      deleteSubtask,
      snoozeTaskReminder,
      cancelTaskReminder,
      updatePreferences,
      updateVoicePreferences,
      updateProactivePreferences,
      updateBackgroundPreferences,
      stopAllBackgroundActivity,
      refreshBackgroundHealth,
      dismissIntervention,
      disableProactiveCategory,
      triggerManualBriefing,
      requestNotificationPermissions,
      getFilteredTasks,
    }),
    [
      tasks,
      prioritizedTasks,
      analytics,
      progress,
      preferences,
      voicePreferences,
      proactivePreferences,
      backgroundPreferences,
      backgroundHealth,
      dailyRitual,
      recentEvents,
      proactiveInterventions,
      notificationPermission,
      loading,
      error,
      refreshTasks,
      createTask,
      updateTask,
      toggleTaskCompletion,
      deleteTask,
      addSubtask,
      toggleSubtask,
      deleteSubtask,
      snoozeTaskReminder,
      cancelTaskReminder,
      updatePreferences,
      updateVoicePreferences,
      updateProactivePreferences,
      updateBackgroundPreferences,
      stopAllBackgroundActivity,
      refreshBackgroundHealth,
      dismissIntervention,
      disableProactiveCategory,
      triggerManualBriefing,
      requestNotificationPermissions,
      getFilteredTasks,
    ],
  );

  return <TasksContext.Provider value={value}>{children}</TasksContext.Provider>;
}

export function useTasks(): TasksContextValue {
  const ctx = useContext(TasksContext);
  if (!ctx) {
    throw new Error('useTasks must be used inside TasksProvider');
  }
  return ctx;
}
