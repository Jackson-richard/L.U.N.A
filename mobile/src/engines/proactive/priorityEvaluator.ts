import type {
  InterventionPriority,
  LunaEventType,
  ProactiveCategoryKey,
  ProactiveContextState,
  TaskItem,
} from '@/core/types';

const EVENT_CATEGORY_MAP: Record<LunaEventType, ProactiveCategoryKey> = {
  TASK_CREATED: 'follow_up',
  TASK_UPDATED: 'follow_up',
  TASK_COMPLETED: 'completion',
  TASK_OVERDUE: 'task_overdue',
  DEADLINE_APPROACHING: 'deadline_approaching',
  REMINDER_DUE: 'follow_up',
  TASK_SNOOZED: 'follow_up',
  DAILY_BRIEFING_DUE: 'morning_briefing',
  DAILY_REVIEW_DUE: 'evening_review',
  ALL_DAILY_TASKS_COMPLETED: 'completion',
  MULTIPLE_TASKS_OVERDUE: 'multiple_overdue',
  USER_ACTIVE_LATE: 'late_night',
  REMINDER_DISMISSED: 'follow_up',
  FOLLOW_UP_DUE: 'follow_up',
  PROACTIVE_INTERVENTION_COMPLETED: 'follow_up',
  WORKFLOW_CREATED: 'follow_up',
  WORKFLOW_APPROVED: 'follow_up',
  WORKFLOW_COMPLETED: 'completion',
  WORKFLOW_FAILED: 'task_overdue',
  WORKFLOW_MILESTONE_DUE: 'deadline_approaching',
  WORKFLOW_SCHEDULE_TRIGGERED: 'follow_up',
  WAKE_WORD_ACTIVATED: 'follow_up',
  HANDS_FREE_TURN_COMPLETED: 'completion',
  BACKGROUND_SYNC_TRIGGERED: 'follow_up',
};

export function resolveCategoryForEvent(eventType: LunaEventType): ProactiveCategoryKey {
  return EVENT_CATEGORY_MAP[eventType] ?? 'follow_up';
}

export class PriorityEvaluator {
  evaluate(
    eventType: LunaEventType,
    context: ProactiveContextState,
    task?: TaskItem | null,
  ): InterventionPriority {
    if (eventType === 'DEADLINE_APPROACHING' && task?.deadline) {
      const minutesLeft = (new Date(task.deadline).getTime() - context.now.getTime()) / 60_000;
      if (task.priority === 'critical' || (!Number.isNaN(minutesLeft) && minutesLeft <= 20)) {
        return 'CRITICAL';
      }
      return 'HIGH';
    }

    if (eventType === 'TASK_OVERDUE') {
      if (task?.priority === 'critical' || context.overdueTasks.length >= 3) {
        return 'CRITICAL';
      }
      return 'HIGH';
    }

    if (eventType === 'MULTIPLE_TASKS_OVERDUE') {
      return context.overdueTasks.length >= 4 ? 'CRITICAL' : 'HIGH';
    }

    if (eventType === 'REMINDER_DUE') {
      return task?.priority === 'critical' || task?.priority === 'high' ? 'HIGH' : 'NORMAL';
    }

    if (eventType === 'FOLLOW_UP_DUE') {
      return task?.priority === 'critical' || task?.priority === 'high' ? 'HIGH' : 'NORMAL';
    }

    if (eventType === 'DAILY_BRIEFING_DUE' || eventType === 'DAILY_REVIEW_DUE') {
      return 'NORMAL';
    }

    if (eventType === 'USER_ACTIVE_LATE') {
      return context.analytics.daily.overdueCount > 0 ? 'LOW' : 'NORMAL';
    }

    if (eventType === 'ALL_DAILY_TASKS_COMPLETED') {
      return 'LOW';
    }

    return 'LOW';
  }
}
