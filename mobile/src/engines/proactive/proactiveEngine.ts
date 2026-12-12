import { getLocalDateKey, parseTimeHHMM } from '@/core/dateTime';
import type {
  EngineModule,
  NotificationPreferences,
  PrioritizedTask,
  ProactiveCategoryKey,
  ProactiveContextState,
  ProactiveFollowUpRecord,
  ProactiveInterventionRecord,
  ProactivePreferences,
  ProactiveSuggestion,
  TaskAnalyticsSummary,
  TaskItem,
} from '@/core/types';
import { getLunaDatabase, type SqliteExecutor } from '@/database/sqliteClient';
import { domainEventBus, type PersistentDomainEventBus } from '@/engines/events/eventBus';
import {
  DEFAULT_NOTIFICATION_PREFERENCES,
  DEFAULT_PROACTIVE_PREFERENCES,
  DEFAULT_VOICE_PREFERENCES,
  preferencesRepository,
  type PreferencesRepository,
} from '@/engines/preferences/preferencesRepository';
import { computeTaskAnalytics } from '@/engines/task/analytics';
import { prioritizeTasks } from '@/engines/task/prioritization';
import { BriefingGenerator } from './briefingGenerator';
import { ContextEvaluator } from './contextEvaluator';
import { CooldownManager } from './cooldownManager';
import { EventProcessor } from './eventProcessor';
import { FollowUpManager } from './followUpManager';
import { InterventionPolicy } from './interventionPolicy';
import { NotificationDispatcher } from './notificationDispatcher';
import { PriorityEvaluator, resolveCategoryForEvent } from './priorityEvaluator';
import { ProactiveHistoryRepository } from './proactiveHistoryRepository';
import { VoiceDispatcher } from './voiceDispatcher';

export interface DailyRitualSummary {
  kind: 'morning_briefing' | 'evening_review';
  title: string;
  summary: string;
  highlights: string[];
  dueNow: boolean;
}

export interface ProactiveEvaluationSnapshot {
  tasks: TaskItem[];
  prioritized: PrioritizedTask[];
  analytics: TaskAnalyticsSummary;
  notificationPrefs: NotificationPreferences;
  proactivePrefs?: ProactivePreferences;
  now?: Date;
}

export interface IProactiveEngine extends EngineModule {
  getLatestSuggestion(
    pendingTaskCount: number,
    now?: Date,
    prioritized?: PrioritizedTask[],
    analytics?: TaskAnalyticsSummary,
  ): ProactiveSuggestion;
  syncDailyRituals(
    prefs: NotificationPreferences,
    analytics: TaskAnalyticsSummary,
    prioritized: PrioritizedTask[],
    now?: Date,
  ): Promise<DailyRitualSummary | null>;
  initialize(): Promise<() => void>;
  setForegroundState(isForeground: boolean): void;
  setVoiceConversationActive(active: boolean): void;
  evaluateProactiveCycle(snapshot: ProactiveEvaluationSnapshot): Promise<ProactiveInterventionRecord[]>;
  triggerManualBriefing(kind: 'morning_briefing' | 'evening_review'): Promise<ProactiveInterventionRecord>;
  listRecentInterventions(limit?: number): Promise<ProactiveInterventionRecord[]>;
  listActiveFollowUps(): Promise<ProactiveFollowUpRecord[]>;
  dismissIntervention(interventionId: string): Promise<ProactiveInterventionRecord | null>;
  disableCategory(category: ProactiveCategoryKey): Promise<ProactivePreferences>;
  cancelTaskFollowUps(taskId: string): Promise<void>;
}

export class LunaProactiveEngine implements IProactiveEngine {
  readonly id = 'proactive' as const;
  readonly name = 'Proactive Engine';
  readonly readiness = 'active_cloud' as const;
  readonly summary =
    'Context-aware event intelligence, cooldown/quiet-hour policies, persistent follow-ups, daily briefings/reviews, and Fish Audio + notification dispatch.';

  private isForeground = true;
  private isVoiceConversationActive = false;
  private latestSnapshot: ProactiveEvaluationSnapshot | null = null;
  private cycleInFlight = false;

  readonly contextEvaluator = new ContextEvaluator();
  readonly priorityEvaluator = new PriorityEvaluator();
  readonly cooldownManager: CooldownManager;
  readonly historyRepo: ProactiveHistoryRepository;
  readonly followUpManager: FollowUpManager;
  readonly policy: InterventionPolicy;
  readonly briefingGenerator = new BriefingGenerator();
  readonly voiceDispatcher = new VoiceDispatcher();
  readonly notificationDispatcher = new NotificationDispatcher();
  readonly eventProcessor: EventProcessor;

  constructor(
    private readonly getDb: () => Promise<SqliteExecutor> = getLunaDatabase,
    private readonly eventBus: PersistentDomainEventBus = domainEventBus,
    private readonly prefsRepo: PreferencesRepository = preferencesRepository,
  ) {
    this.cooldownManager = new CooldownManager(this.getDb);
    this.historyRepo = new ProactiveHistoryRepository(this.getDb);
    this.followUpManager = new FollowUpManager(this.getDb);
    this.policy = new InterventionPolicy(this.cooldownManager, this.historyRepo);
    this.eventProcessor = new EventProcessor(
      this.eventBus,
      this.priorityEvaluator,
      this.policy,
      this.cooldownManager,
      this.historyRepo,
      this.followUpManager,
      this.briefingGenerator,
      this.voiceDispatcher,
      this.notificationDispatcher,
    );
  }

  setForegroundState(isForeground: boolean): void {
    this.isForeground = isForeground;
  }

  setVoiceConversationActive(active: boolean): void {
    this.isVoiceConversationActive = active;
  }

  async initialize(): Promise<() => void> {
    this.eventProcessor.startListening(async () => this.buildCurrentContext());
    return () => {
      this.eventProcessor.stopListening();
    };
  }

  private async buildCurrentContext(override?: ProactiveEvaluationSnapshot): Promise<ProactiveContextState> {
    const snap = override ?? this.latestSnapshot;
    const now = snap?.now ?? new Date();
    const [notificationPrefs, proactivePrefs, voicePrefs, deliveredToday] = await Promise.all([
      snap?.notificationPrefs
        ? Promise.resolve(snap.notificationPrefs)
        : this.prefsRepo.getNotificationPreferences().catch(() => DEFAULT_NOTIFICATION_PREFERENCES),
      snap?.proactivePrefs
        ? Promise.resolve(snap.proactivePrefs)
        : this.prefsRepo.getProactivePreferences().catch(() => DEFAULT_PROACTIVE_PREFERENCES),
      this.prefsRepo.getVoicePreferences().catch(() => DEFAULT_VOICE_PREFERENCES),
      this.cooldownManager.getDailyDeliveredCount(now),
    ]);

    const tasks = snap?.tasks ?? [];
    const analytics = snap?.analytics ?? computeTaskAnalytics(tasks, now);
    const prioritized =
      snap?.prioritized ??
      prioritizeTasks(
        tasks.filter((t) => t.status === 'pending'),
        now,
        notificationPrefs.deadlineLeadMinutes,
      );

    return this.contextEvaluator.evaluate({
      now,
      isForeground: this.isForeground,
      isVoiceConversationActive: this.isVoiceConversationActive,
      tasks,
      prioritizedTasks: prioritized,
      analytics,
      recentInteractionCount: 0,
      interventionsTodayCount: deliveredToday,
      notificationPreferences: notificationPrefs,
      proactivePreferences: proactivePrefs,
      voicePreferences: voicePrefs,
    });
  }

  getLatestSuggestion(
    pendingTaskCount: number,
    now: Date = new Date(),
    prioritized: PrioritizedTask[] = [],
    analytics?: TaskAnalyticsSummary,
  ): ProactiveSuggestion {
    const overdueCount =
      analytics?.daily.overdueCount ?? prioritized.filter((p) => p.isOverdue).length;
    const topItem = prioritized[0];

    if (overdueCount >= 2) {
      return {
        id: `proactive-multi-overdue-${getLocalDateKey(now)}`,
        title: `${overdueCount} Overdue Tasks Need Attention`,
        message: topItem
          ? `Start with "${topItem.task.title}" (${topItem.reason}), or reschedule overdue items cleanly.`
          : `${overdueCount} pending tasks passed their deadline.`,
        category: 'alert',
        simulated: false,
        actionLabel: 'Review Overdue',
        actionRoute: '/tasks',
        generatedAt: now.toISOString(),
      };
    }

    if (overdueCount > 0 && topItem) {
      return {
        id: `proactive-overdue-${topItem.task.id}`,
        title: `Overdue: ${topItem.task.title}`,
        message: `"${topItem.task.title}" passed its deadline (${topItem.reason}). Completing or rescheduling it restores your cadence.`,
        category: 'alert',
        simulated: false,
        actionLabel: 'Review Overdue',
        actionRoute: '/tasks',
        generatedAt: now.toISOString(),
      };
    }

    if (topItem) {
      return {
        id: `proactive-focus-${topItem.task.id}`,
        title: `Recommended Focus: ${topItem.task.title}`,
        message: `Ranked #1 (${topItem.reason}). ${
          topItem.task.subtasks.length > 0
            ? `${topItem.task.subtasks.filter((s) => s.completed).length}/${topItem.task.subtasks.length} subtasks complete.`
            : 'Ready whenever you want to begin.'
        }`,
        category: 'focus',
        simulated: false,
        actionLabel: 'Open Tasks',
        actionRoute: '/tasks',
        generatedAt: now.toISOString(),
      };
    }

    if (pendingTaskCount === 0) {
      return {
        id: 'proactive-clear-deck',
        title: 'Runway Clear',
        message:
          analytics && analytics.daily.completedToday > 0
            ? `That's everything on today's list — ${analytics.daily.completedToday} completed (${analytics.weekly.streakDays}d streak). Nicely done!`
            : 'Your local task queue is clear. Capture one prioritized task with a deadline to engage LUNA’s scheduling engine.',
        category: 'planning',
        simulated: false,
        actionLabel: 'Plan Task',
        actionRoute: '/tasks',
        generatedAt: now.toISOString(),
      };
    }

    return {
      id: 'proactive-general',
      title: 'Stay on Cadence',
      message: `${pendingTaskCount} pending ${pendingTaskCount === 1 ? 'task' : 'tasks'} active in local SQLite storage.`,
      category: 'focus',
      simulated: false,
      actionLabel: 'View Queue',
      actionRoute: '/tasks',
      generatedAt: now.toISOString(),
    };
  }

  async syncDailyRituals(
    prefs: NotificationPreferences,
    analytics: TaskAnalyticsSummary,
    prioritized: PrioritizedTask[],
    now: Date = new Date(),
  ): Promise<DailyRitualSummary | null> {
    const dateKey = getLocalDateKey(now);
    const nowMinutes = now.getHours() * 60 + now.getMinutes();
    const morning = parseTimeHHMM(prefs.morningBriefingTime);
    const evening = parseTimeHHMM(prefs.eveningReviewTime);
    const morningMin = morning.hour * 60 + morning.minute;
    const eveningMin = evening.hour * 60 + evening.minute;

    const tempContext = this.contextEvaluator.evaluate({
      now,
      isForeground: this.isForeground,
      isVoiceConversationActive: this.isVoiceConversationActive,
      tasks: prioritized.map((p) => p.task),
      prioritizedTasks: prioritized,
      analytics,
      recentInteractionCount: 0,
      interventionsTodayCount: 0,
      notificationPreferences: prefs,
      proactivePreferences: DEFAULT_PROACTIVE_PREFERENCES,
      voicePreferences: DEFAULT_VOICE_PREFERENCES,
    });

    if (prefs.eveningReviewEnabled && nowMinutes >= eveningMin) {
      await this.eventBus.emit({
        type: 'DAILY_REVIEW_DUE',
        entityId: dateKey,
        dedupeKey: `DAILY_REVIEW_DUE:${dateKey}`,
        payload: {
          dateKey,
          completedToday: analytics.daily.completedToday,
          pendingTotal: analytics.daily.pendingTotal,
          overdueCount: analytics.daily.overdueCount,
        },
        createdAt: now.toISOString(),
      });

      const localCopy = this.briefingGenerator.buildLocalCopy('DAILY_REVIEW_DUE', tempContext);
      return {
        kind: 'evening_review',
        title: localCopy.title,
        summary: localCopy.message,
        highlights: localCopy.highlights,
        dueNow: true,
      };
    }

    if (prefs.morningBriefingEnabled && nowMinutes >= morningMin) {
      await this.eventBus.emit({
        type: 'DAILY_BRIEFING_DUE',
        entityId: dateKey,
        dedupeKey: `DAILY_BRIEFING_DUE:${dateKey}`,
        payload: {
          dateKey,
          dueTodayCount: analytics.daily.dueTodayCount,
          overdueCount: analytics.daily.overdueCount,
          topTaskTitle: prioritized[0]?.task.title ?? null,
        },
        createdAt: now.toISOString(),
      });

      const localCopy = this.briefingGenerator.buildLocalCopy('DAILY_BRIEFING_DUE', tempContext);
      return {
        kind: 'morning_briefing',
        title: localCopy.title,
        summary: localCopy.message,
        highlights: localCopy.highlights,
        dueNow: true,
      };
    }

    return null;
  }

  async evaluateProactiveCycle(
    snapshot: ProactiveEvaluationSnapshot,
  ): Promise<ProactiveInterventionRecord[]> {
    this.latestSnapshot = snapshot;
    if (this.cycleInFlight) {
      return [];
    }
    this.cycleInFlight = true;

    try {
      const now = snapshot.now ?? new Date();
      const dateKey = getLocalDateKey(now);
      const context = await this.buildCurrentContext(snapshot);

      // 1. Emit composite proactive events from observed task/time state cleanly (deduped).
      if (context.overdueTasks.length >= 2) {
        await this.eventBus.emit({
          type: 'MULTIPLE_TASKS_OVERDUE',
          entityId: dateKey,
          dedupeKey: `MULTIPLE_TASKS_OVERDUE:${dateKey}:${context.overdueTasks.length}`,
          payload: {
            overdueCount: context.overdueTasks.length,
            topTaskId: context.overdueTasks[0]?.id ?? null,
          },
          createdAt: now.toISOString(),
        });
      }

      if (
        snapshot.analytics.daily.completedToday > 0 &&
        snapshot.analytics.daily.pendingTotal === 0
      ) {
        await this.eventBus.emit({
          type: 'ALL_DAILY_TASKS_COMPLETED',
          entityId: dateKey,
          dedupeKey: `ALL_DAILY_TASKS_COMPLETED:${dateKey}:${snapshot.analytics.daily.completedToday}`,
          payload: { completedToday: snapshot.analytics.daily.completedToday },
          createdAt: now.toISOString(),
        });
      }

      if (context.isLateNightActivity) {
        await this.eventBus.emit({
          type: 'USER_ACTIVE_LATE',
          entityId: dateKey,
          dedupeKey: `USER_ACTIVE_LATE:${dateKey}`,
          payload: {
            sleepStart: context.proactivePreferences.sleepStart,
            pendingTotal: snapshot.analytics.daily.pendingTotal,
          },
          createdAt: now.toISOString(),
        });
      }

      // 2. Schedule follow-ups for high-priority unfinished tasks approaching late afternoon if none exist.
      if (now.getHours() >= 14) {
        for (const highTask of context.highPriorityUnfinishedTasks.slice(0, 2)) {
          await this.followUpManager.scheduleFollowUp({
            task: highTask,
            triggerEventType: 'FOLLOW_UP_DUE',
            category: 'follow_up',
            reason: `High-priority task "${highTask.title}" still pending`,
            proactivePrefs: context.proactivePreferences,
            notificationPrefs: context.notificationPreferences,
            delayMinutes: context.proactivePreferences.followUpFrequencyMinutes,
            now,
          });
        }
      }

      // 3. Emit FOLLOW_UP_DUE for any due persisted follow-ups whose tasks remain pending.
      const dueFollowUps = await this.followUpManager.listDueFollowUps(now);
      for (const followUp of dueFollowUps) {
        const target = snapshot.tasks.find((t) => t.id === followUp.taskId);
        if (!target || target.status !== 'pending') {
          await this.followUpManager.cancelFollowUpsForTask(followUp.taskId);
          continue;
        }
        await this.eventBus.emit({
          type: 'FOLLOW_UP_DUE',
          entityId: target.id,
          dedupeKey: `FOLLOW_UP_DUE:${followUp.id}:${followUp.attemptCount}`,
          payload: {
            taskId: target.id,
            title: target.title,
            attemptCount: followUp.attemptCount + 1,
          },
          createdAt: now.toISOString(),
        });
        await this.followUpManager.markAttempted(
          followUp.id,
          context.proactivePreferences,
          context.notificationPreferences,
          now,
        );
      }

      // 4. Recover and process any unprocessed domain events (crash/restart resilient).
      const recovered = await this.eventProcessor.recoverUnprocessedEvents(context);
      return recovered.delivered;
    } finally {
      this.cycleInFlight = false;
    }
  }

  async triggerManualBriefing(
    kind: 'morning_briefing' | 'evening_review',
  ): Promise<ProactiveInterventionRecord> {
    const context = await this.buildCurrentContext();
    const eventType = kind === 'morning_briefing' ? 'DAILY_BRIEFING_DUE' : 'DAILY_REVIEW_DUE';
    const category = resolveCategoryForEvent(eventType);

    return this.eventProcessor.evaluateAndDispatchCandidate(
      {
        eventType,
        category,
        priority: 'NORMAL',
        dedupeKey: `manual:${kind}:${Date.now()}`,
        cooldownKey: `manual:${kind}`,
        reason:
          kind === 'morning_briefing'
            ? 'User requested spoken morning briefing'
            : 'User requested spoken evening review',
        manualTrigger: true,
      },
      context,
      context.prioritizedTasks[0]?.task ?? null,
    );
  }

  async listRecentInterventions(limit = 25): Promise<ProactiveInterventionRecord[]> {
    return this.historyRepo.listRecentInterventions(limit);
  }

  async listActiveFollowUps(): Promise<ProactiveFollowUpRecord[]> {
    return this.followUpManager.listActiveFollowUps();
  }

  async dismissIntervention(interventionId: string): Promise<ProactiveInterventionRecord | null> {
    const dismissed = await this.historyRepo.dismissIntervention(interventionId);
    if (dismissed?.taskId) {
      await this.eventBus.emit({
        type: 'REMINDER_DISMISSED',
        entityId: dismissed.taskId,
        dedupeKey: `REMINDER_DISMISSED:${dismissed.taskId}:${interventionId}`,
        payload: { taskId: dismissed.taskId, interventionId },
      });
    }
    return dismissed;
  }

  async disableCategory(category: ProactiveCategoryKey): Promise<ProactivePreferences> {
    const current = await this.prefsRepo.getProactivePreferences();
    if (current.disabledCategories.includes(category)) {
      return current;
    }
    return this.prefsRepo.updateProactivePreferences({
      disabledCategories: [...current.disabledCategories, category],
    });
  }

  async cancelTaskFollowUps(taskId: string): Promise<void> {
    await this.followUpManager.cancelFollowUpsForTask(taskId);
  }
}

export const proactiveEngine: IProactiveEngine = new LunaProactiveEngine();
