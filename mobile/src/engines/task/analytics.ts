import {
  getLastNDays,
  getLocalDateKey,
  isOverdueDeadline,
  isSameLocalDay,
} from '@/core/dateTime';
import type {
  CategoryAnalyticsItem,
  TaskAnalyticsSummary,
  TaskCategory,
  TaskItem,
} from '@/core/types';

const ALL_CATEGORIES: TaskCategory[] = [
  'work',
  'personal',
  'health',
  'finance',
  'learning',
  'general',
];

export function computeTaskAnalytics(
  tasks: TaskItem[],
  now: Date = new Date(),
): TaskAnalyticsSummary {
  const completedTodayTasks = tasks.filter(
    (t) => t.status === 'completed' && t.completedAt && isSameLocalDay(t.completedAt, now),
  );
  const pendingTasks = tasks.filter((t) => t.status === 'pending');
  const overdueTasks = pendingTasks.filter((t) => isOverdueDeadline(t.deadline, t.status, now));
  const dueTodayPending = pendingTasks.filter((t) => t.deadline && isSameLocalDay(t.deadline, now));

  const dailyDenominator = completedTodayTasks.length + dueTodayPending.length;
  const completionRate =
    dailyDenominator > 0
      ? Math.round((completedTodayTasks.length / dailyDenominator) * 100)
      : tasks.length > 0
        ? Math.round((tasks.filter((t) => t.status === 'completed').length / tasks.length) * 100)
        : 0;

  const completedMinutesToday = completedTodayTasks.reduce(
    (sum, t) => sum + (t.estimatedMinutes ?? 0),
    0,
  );
  const plannedMinutesToday =
    completedMinutesToday +
    dueTodayPending.reduce((sum, t) => sum + (t.estimatedMinutes ?? 0), 0);

  // Build 7-day completion trend
  const last7Days = getLastNDays(7, now);
  const completedByDateKey = new Map<string, number>();

  for (const task of tasks) {
    if (task.status === 'completed' && task.completedAt) {
      const parsed = new Date(task.completedAt);
      if (!Number.isNaN(parsed.getTime())) {
        const key = getLocalDateKey(parsed);
        completedByDateKey.set(key, (completedByDateKey.get(key) ?? 0) + 1);
      }
    }
  }

  const dailyBreakdown = last7Days.map((day) => ({
    dateKey: day.dateKey,
    label: day.label,
    completedCount: completedByDateKey.get(day.dateKey) ?? 0,
  }));

  const totalCompleted7d = dailyBreakdown.reduce((sum, day) => sum + day.completedCount, 0);

  // Calculate consecutive active completion streak ending today (or yesterday if today is 0 so far)
  let streakDays = 0;
  const cursor = new Date(now);
  cursor.setHours(12, 0, 0, 0);
  if ((completedByDateKey.get(getLocalDateKey(cursor)) ?? 0) === 0) {
    cursor.setDate(cursor.getDate() - 1);
  }
  while ((completedByDateKey.get(getLocalDateKey(cursor)) ?? 0) > 0) {
    streakDays += 1;
    cursor.setDate(cursor.getDate() - 1);
  }

  const categoryBreakdown: CategoryAnalyticsItem[] = ALL_CATEGORIES.map((category) => {
    const matches = tasks.filter((t) => t.category === category);
    return {
      category,
      pending: matches.filter((t) => t.status === 'pending').length,
      completed: matches.filter((t) => t.status === 'completed').length,
    };
  }).filter((item) => item.pending > 0 || item.completed > 0);

  return {
    daily: {
      completedToday: completedTodayTasks.length,
      pendingTotal: pendingTasks.length,
      overdueCount: overdueTasks.length,
      dueTodayCount: dueTodayPending.length,
      completionRate,
      plannedMinutesToday,
      completedMinutesToday,
    },
    weekly: {
      totalCompleted7d,
      dailyBreakdown,
      categoryBreakdown,
      streakDays,
    },
  };
}
