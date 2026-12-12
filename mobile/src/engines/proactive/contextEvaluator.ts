import {
  getLocalDateKey,
  isApproachingDeadline,
  isOverdueDeadline,
  isWithinQuietHours,
  isWithinTimeWindow,
} from '@/core/dateTime';
import type {
  NotificationPreferences,
  PrioritizedTask,
  ProactiveContextState,
  ProactivePreferences,
  TaskAnalyticsSummary,
  TaskItem,
  VoicePreferences,
} from '@/core/types';

export interface EvaluateContextInput {
  now?: Date;
  isForeground: boolean;
  isVoiceConversationActive: boolean;
  tasks: TaskItem[];
  prioritizedTasks: PrioritizedTask[];
  analytics: TaskAnalyticsSummary;
  recentInteractionCount: number;
  interventionsTodayCount: number;
  notificationPreferences: NotificationPreferences;
  proactivePreferences: ProactivePreferences;
  voicePreferences: VoicePreferences;
}

const WEEKDAYS = [
  'Sunday',
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
] as const;

/**
 * Evaluates strictly observed local task, schedule, lifecycle, and conversation state.
 * Never fabricates activity, emotion, or off-app context.
 */
export class ContextEvaluator {
  evaluate(input: EvaluateContextInput): ProactiveContextState {
    const now = input.now ?? new Date();
    const dateKey = getLocalDateKey(now);
    const dayOfWeek = WEEKDAYS[now.getDay()] ?? 'Today';

    const pendingTasks = input.tasks.filter((task) => task.status === 'pending');
    const overdueTasks = pendingTasks.filter((task) =>
      isOverdueDeadline(task.deadline, task.status, now),
    );
    const approachingDeadlineTasks = pendingTasks.filter((task) =>
      isApproachingDeadline(
        task.deadline,
        task.status,
        input.notificationPreferences.deadlineLeadMinutes,
        now,
      ),
    );

    const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    const unfinishedPriorDayTasks = pendingTasks.filter((task) => {
      const createdMs = new Date(task.createdAt).getTime();
      return !Number.isNaN(createdMs) && createdMs < startOfToday;
    });

    const highPriorityUnfinishedTasks = pendingTasks.filter(
      (task) => task.priority === 'critical' || task.priority === 'high',
    );

    const withinQuietHours = isWithinQuietHours(now, input.notificationPreferences);
    const withinSleepSchedule = input.proactivePreferences.sleepScheduleEnabled
      ? isWithinTimeWindow(
          now,
          input.proactivePreferences.sleepStart,
          input.proactivePreferences.sleepEnd,
        )
      : false;

    const isLateNightActivity = input.isForeground && withinSleepSchedule;

    return {
      now,
      dayOfWeek,
      dateKey,
      isForeground: input.isForeground,
      isVoiceConversationActive: input.isVoiceConversationActive,
      withinQuietHours,
      withinSleepSchedule,
      isLateNightActivity,
      tasks: input.tasks,
      prioritizedTasks: input.prioritizedTasks,
      analytics: input.analytics,
      overdueTasks,
      approachingDeadlineTasks,
      unfinishedPriorDayTasks,
      highPriorityUnfinishedTasks,
      recentInteractionCount: input.recentInteractionCount,
      interventionsTodayCount: input.interventionsTodayCount,
      notificationPreferences: input.notificationPreferences,
      proactivePreferences: input.proactivePreferences,
      voicePreferences: input.voicePreferences,
    };
  }
}
