import { logger } from '@/core/logger';
import type {
  InterventionPriority,
  LunaDomainEvent,
  LunaEventType,
  ProactiveCategoryKey,
  ProactiveContextState,
  ProactiveDeliveryChannel,
  ProactiveDeliveryStatus,
  ProactiveInterventionRecord,
  TaskItem,
} from '@/core/types';
import type { PersistentDomainEventBus } from '@/engines/events/eventBus';
import type { BriefingGenerator } from './briefingGenerator';
import type { CooldownManager } from './cooldownManager';
import type { FollowUpManager } from './followUpManager';
import type { InterventionCandidate, InterventionPolicy } from './interventionPolicy';
import type { NotificationDispatcher } from './notificationDispatcher';
import { PriorityEvaluator, resolveCategoryForEvent } from './priorityEvaluator';
import type { ProactiveHistoryRepository } from './proactiveHistoryRepository';
import type { VoiceDispatcher } from './voiceDispatcher';

export interface ProcessedCycleOutcome {
  delivered: ProactiveInterventionRecord[];
  suppressedCount: number;
}

const DEFAULT_COOLDOWN_MINUTES: Record<ProactiveCategoryKey, number> = {
  morning_briefing: 12 * 60,
  evening_review: 12 * 60,
  deadline_approaching: 45,
  task_overdue: 90,
  multiple_overdue: 180,
  follow_up: 60,
  late_night: 8 * 60,
  completion: 8 * 60,
};

const SKIP_DIRECT_INTERVENTION: Set<LunaEventType> = new Set([
  'TASK_CREATED',
  'TASK_UPDATED',
  'TASK_COMPLETED',
  'TASK_SNOOZED',
  'REMINDER_DISMISSED',
  'PROACTIVE_INTERVENTION_COMPLETED',
]);

export class EventProcessor {
  private readonly processingQueue = new Set<string>();
  private unsubscribeBus: (() => void) | null = null;

  constructor(
    private readonly eventBus: PersistentDomainEventBus,
    private readonly priorityEvaluator: PriorityEvaluator,
    private readonly policy: InterventionPolicy,
    private readonly cooldowns: CooldownManager,
    private readonly history: ProactiveHistoryRepository,
    private readonly followUps: FollowUpManager,
    private readonly briefing: BriefingGenerator,
    private readonly voiceDispatcher: VoiceDispatcher,
    private readonly notificationDispatcher: NotificationDispatcher,
  ) {}

  startListening(getContext: () => Promise<ProactiveContextState>): void {
    if (this.unsubscribeBus) {
      return;
    }
    this.unsubscribeBus = this.eventBus.subscribe(async (event) => {
      if (this.processingQueue.has(event.id)) {
        return;
      }
      this.processingQueue.add(event.id);
      try {
        const ctx = await getContext();
        await this.processSingleEvent(event, ctx);
      } catch (err) {
        logger.warn('ProactiveEventProcessor', 'Failed to handle live event', {
          eventType: event.type,
          message: err instanceof Error ? err.message : String(err),
        });
      } finally {
        this.processingQueue.delete(event.id);
      }
    });
  }

  stopListening(): void {
    this.unsubscribeBus?.();
    this.unsubscribeBus = null;
  }

  async recoverUnprocessedEvents(context: ProactiveContextState): Promise<ProcessedCycleOutcome> {
    const pendingEvents = await this.eventBus.listUnprocessedEvents(25);
    const delivered: ProactiveInterventionRecord[] = [];
    let suppressedCount = 0;

    for (const event of pendingEvents) {
      const record = await this.processSingleEvent(event, context);
      if (record) {
        if (record.status === 'delivered') {
          delivered.push(record);
        } else {
          suppressedCount += 1;
        }
      }
    }

    return { delivered, suppressedCount };
  }

  async processSingleEvent(
    event: LunaDomainEvent,
    context: ProactiveContextState,
  ): Promise<ProactiveInterventionRecord | null> {
    try {
      // Handle lifecycle mutations on follow-ups cleanly before deciding interventions.
      if (
        event.type === 'TASK_COMPLETED' ||
        event.type === 'REMINDER_DISMISSED' ||
        event.type === 'TASK_UPDATED'
      ) {
        const taskId = typeof event.payload.taskId === 'string' ? event.payload.taskId : event.entityId;
        if (taskId) {
          await this.followUps.cancelFollowUpsForTask(taskId);
        }
        await this.eventBus.markProcessed(event.id);
        return null;
      }

      if (event.type === 'TASK_SNOOZED') {
        const taskId = typeof event.payload.taskId === 'string' ? event.payload.taskId : event.entityId;
        const targetTask = taskId ? context.tasks.find((t) => t.id === taskId) : null;
        if (targetTask) {
          await this.followUps.scheduleFollowUp({
            task: targetTask,
            triggerEventType: 'TASK_SNOOZED',
            category: 'follow_up',
            reason: 'Check back after reminder snooze',
            proactivePrefs: context.proactivePreferences,
            notificationPrefs: context.notificationPreferences,
            delayMinutes: context.proactivePreferences.followUpFrequencyMinutes,
            now: context.now,
          });
        }
        await this.eventBus.markProcessed(event.id);
        return null;
      }

      if (SKIP_DIRECT_INTERVENTION.has(event.type)) {
        await this.eventBus.markProcessed(event.id);
        return null;
      }

      const taskId =
        typeof event.payload.taskId === 'string'
          ? event.payload.taskId
          : event.type === 'TASK_OVERDUE' ||
              event.type === 'DEADLINE_APPROACHING' ||
              event.type === 'REMINDER_DUE' ||
              event.type === 'FOLLOW_UP_DUE'
            ? event.entityId
            : null;
      const focusTask = taskId ? context.tasks.find((t) => t.id === taskId) ?? null : null;

      // Skip task-specific interventions if task was already completed or deleted.
      if (taskId && (!focusTask || focusTask.status !== 'pending')) {
        await this.eventBus.markProcessed(event.id);
        return null;
      }

      const category = resolveCategoryForEvent(event.type);
      const priority = this.priorityEvaluator.evaluate(event.type, context, focusTask);
      const reason = this.buildEventReason(event, context, focusTask);

      const expiresAt =
        event.type === 'DAILY_BRIEFING_DUE' || event.type === 'DAILY_REVIEW_DUE'
          ? new Date(context.now.getTime() + 6 * 3600_000).toISOString()
          : event.type === 'USER_ACTIVE_LATE'
            ? new Date(context.now.getTime() + 2 * 3600_000).toISOString()
            : null;

      const candidate: InterventionCandidate = {
        eventId: event.id,
        eventType: event.type,
        category,
        priority,
        taskId,
        dedupeKey: `int:${event.dedupeKey}`,
        cooldownKey: taskId ? `cat:${category}:task:${taskId}` : `cat:${category}:${context.dateKey}`,
        reason,
        expiresAt,
      };

      const record = await this.evaluateAndDispatchCandidate(candidate, context, focusTask);

      // Schedule persistent follow-ups for eligible actionable events when needed.
      if (
        focusTask &&
        (event.type === 'TASK_OVERDUE' ||
          event.type === 'DEADLINE_APPROACHING' ||
          event.type === 'REMINDER_DUE')
      ) {
        await this.followUps.scheduleFollowUp({
          task: focusTask,
          triggerEventType: event.type,
          category: 'follow_up',
          reason: `Follow up on "${focusTask.title}" (${event.type.toLowerCase()})`,
          proactivePrefs: context.proactivePreferences,
          notificationPrefs: context.notificationPreferences,
          now: context.now,
        });
      }

      await this.eventBus.markProcessed(event.id);
      return record;
    } catch (err) {
      logger.warn('ProactiveEventProcessor', 'Event processing failed cleanly', {
        eventId: event.id,
        eventType: event.type,
        message: err instanceof Error ? err.message : String(err),
      });
      return null;
    }
  }

  async evaluateAndDispatchCandidate(
    candidate: InterventionCandidate,
    context: ProactiveContextState,
    focusTask?: TaskItem | null,
  ): Promise<ProactiveInterventionRecord> {
    const decision = await this.policy.evaluate(candidate, context);

    if (!decision.approved) {
      return this.history.recordIntervention({
        eventId: candidate.eventId,
        eventType: candidate.eventType,
        category: candidate.category,
        taskId: candidate.taskId,
        priority: candidate.priority,
        reason: decision.suppressReason ?? candidate.reason,
        message: '',
        channel: 'none',
        status: 'suppressed',
        dedupeKey: candidate.dedupeKey,
        expiresAt: candidate.expiresAt,
        createdAt: context.now.toISOString(),
      });
    }

    const generated = await this.briefing.compose({
      eventType: candidate.eventType,
      priority: candidate.priority,
      reason: candidate.reason,
      context,
      useAiCopy: decision.useAiCopy,
      focusTask,
    });

    let finalChannel: ProactiveDeliveryChannel = decision.channel;
    let finalStatus: ProactiveDeliveryStatus = 'delivered';

    if (decision.channel === 'voice') {
      const voiceRes = await this.voiceDispatcher.speakProactiveMessage(
        generated.message,
        context.voicePreferences,
      );
      if (!voiceRes.delivered) {
        // Degrade gracefully to local notification when allowed, never claiming voice succeeded.
        if (context.notificationPreferences.remindersEnabled) {
          const notifRes = await this.notificationDispatcher.dispatch({
            dedupeKey: candidate.dedupeKey,
            title: generated.title,
            message: generated.message,
            category: candidate.category,
            taskId: candidate.taskId,
          });
          finalChannel = notifRes.delivered ? 'notification' : 'in_app';
          finalStatus = notifRes.delivered ? 'delivered' : 'failed';
        } else {
          finalChannel = 'in_app';
          finalStatus = 'delivered';
        }
      }
    } else if (decision.channel === 'notification') {
      const notifRes = await this.notificationDispatcher.dispatch({
        dedupeKey: candidate.dedupeKey,
        title: generated.title,
        message: generated.message,
        category: candidate.category,
        taskId: candidate.taskId,
      });
      finalStatus = notifRes.delivered ? 'delivered' : 'failed';
    }

    const cooldownMinutes = Math.max(
      15,
      candidate.category === 'follow_up'
        ? context.proactivePreferences.followUpFrequencyMinutes
        : candidate.category === 'task_overdue' || candidate.category === 'deadline_approaching'
          ? context.proactivePreferences.reminderFrequencyMinutes
          : DEFAULT_COOLDOWN_MINUTES[candidate.category] ?? 60,
    );

    if (finalStatus === 'delivered') {
      await this.cooldowns.recordTrigger(candidate.cooldownKey, cooldownMinutes, context.now);
      const completedEvt = await this.eventBus.emit({
        type: 'PROACTIVE_INTERVENTION_COMPLETED',
        entityId: candidate.taskId ?? candidate.category,
        dedupeKey: `PROACTIVE_DONE:${candidate.dedupeKey}`,
        payload: {
          sourceEventType: candidate.eventType,
          channel: finalChannel,
          priority: candidate.priority,
          usedAi: generated.usedAi,
        },
        createdAt: context.now.toISOString(),
      });
      if (completedEvt.event) {
        await this.eventBus.markProcessed(completedEvt.event.id);
      }
    }

    return this.history.recordIntervention({
      eventId: candidate.eventId,
      eventType: candidate.eventType,
      category: candidate.category,
      taskId: candidate.taskId,
      priority: candidate.priority,
      reason: candidate.reason,
      message: generated.message,
      channel: finalChannel,
      status: finalStatus,
      dedupeKey: candidate.dedupeKey,
      usedAi: generated.usedAi,
      expiresAt: candidate.expiresAt,
      createdAt: context.now.toISOString(),
    });
  }

  private buildEventReason(
    event: LunaDomainEvent,
    context: ProactiveContextState,
    focusTask: TaskItem | null,
  ): string {
    switch (event.type) {
      case 'DAILY_BRIEFING_DUE':
        return `${context.dayOfWeek} morning briefing (${context.analytics.daily.pendingTotal} pending tasks)`;
      case 'DAILY_REVIEW_DUE':
        return `Evening review (${context.analytics.daily.completedToday} done, ${context.analytics.daily.completionRate}% rate)`;
      case 'DEADLINE_APPROACHING':
        return focusTask
          ? `"${focusTask.title}" deadline within ${context.notificationPreferences.deadlineLeadMinutes}m`
          : 'Upcoming deadline approaching';
      case 'TASK_OVERDUE':
        return focusTask ? `"${focusTask.title}" passed its deadline` : 'Pending task became overdue';
      case 'MULTIPLE_TASKS_OVERDUE':
        return `${context.overdueTasks.length} tasks currently overdue`;
      case 'ALL_DAILY_TASKS_COMPLETED':
        return `All ${context.analytics.daily.completedToday} planned tasks completed today`;
      case 'USER_ACTIVE_LATE':
        return `App active during sleep schedule (${context.proactivePreferences.sleepStart}–${context.proactivePreferences.sleepEnd})`;
      case 'FOLLOW_UP_DUE':
        return focusTask ? `Scheduled follow-up on "${focusTask.title}"` : 'Scheduled task follow-up due';
      case 'REMINDER_DUE':
        return focusTask ? `Reminder time reached for "${focusTask.title}"` : 'Scheduled reminder due';
      default:
        return `${event.type} detected`;
    }
  }

  resolvePriority(
    eventType: LunaEventType,
    context: ProactiveContextState,
    task?: TaskItem | null,
  ): InterventionPriority {
    return this.priorityEvaluator.evaluate(eventType, context, task);
  }
}
