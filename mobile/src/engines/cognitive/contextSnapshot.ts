import { isOverdueDeadline, isSameLocalDay } from '@/core/dateTime';
import type { NotificationPreferences, TaskAnalyticsSummary, TaskItem } from '@/core/types';
import { preferencesRepository, type PreferencesRepository } from '@/engines/preferences/preferencesRepository';
import { taskEngine, type ITaskEngine } from '@/engines/task/taskEngine';

export interface BackendTaskSnapshotItem {
  id: string;
  title: string;
  category: string;
  priority: TaskItem['priority'];
  status: TaskItem['status'];
  deadline: string | null;
  estimated_minutes: number | null;
  recurrence_rule: string;
  reminder_at: string | null;
  subtasks_completed: number;
  subtasks_total: number;
  is_overdue: boolean;
}

export interface BackendContextSnapshot {
  local_iso: string;
  timezone: string;
  today_tasks: BackendTaskSnapshotItem[];
  pending_tasks: BackendTaskSnapshotItem[];
  completed_tasks: BackendTaskSnapshotItem[];
  overdue_tasks: BackendTaskSnapshotItem[];
  upcoming_deadlines: BackendTaskSnapshotItem[];
  progress: {
    completed_today: number;
    pending_total: number;
    overdue_count: number;
    due_today_count: number;
    completion_rate: number;
    planned_minutes_today: number;
    completed_minutes_today: number;
    streak_days: number;
    weekly_completed_7d: number;
  };
  preferences: {
    reminders_enabled: boolean;
    deadline_alerts_enabled: boolean;
    deadline_lead_minutes: number;
    morning_briefing_enabled: boolean;
    morning_briefing_time: string;
    evening_review_enabled: boolean;
    evening_review_time: string;
    quiet_hours_enabled: boolean;
    quiet_hours_start: string;
    quiet_hours_end: string;
  };
  memory_context?: string | null;
}

function toSnapshotItem(task: TaskItem, now: Date): BackendTaskSnapshotItem {
  return {
    id: task.id,
    title: task.title,
    category: task.category,
    priority: task.priority,
    status: task.status,
    deadline: task.deadline,
    estimated_minutes: task.estimatedMinutes,
    recurrence_rule: task.recurrenceRule,
    reminder_at: task.reminderAt,
    subtasks_completed: task.subtasks.filter((s) => s.completed).length,
    subtasks_total: task.subtasks.length,
    is_overdue: isOverdueDeadline(task.deadline, task.status, now),
  };
}

export function formatContextSnapshot(
  allTasks: TaskItem[],
  analytics: TaskAnalyticsSummary,
  prefs: NotificationPreferences,
  now: Date = new Date(),
): BackendContextSnapshot {
  const pending = allTasks.filter((t) => t.status === 'pending');
  const completed = allTasks.filter((t) => t.status === 'completed');
  const overdue = pending.filter((t) => isOverdueDeadline(t.deadline, t.status, now));
  const todayTasks = allTasks.filter(
    (t) =>
      (t.deadline && isSameLocalDay(t.deadline, now)) ||
      (t.completedAt && isSameLocalDay(t.completedAt, now)),
  );
  const upcoming = [...pending]
    .filter((t) => t.deadline && !isOverdueDeadline(t.deadline, t.status, now))
    .sort((a, b) => new Date(a.deadline ?? 0).getTime() - new Date(b.deadline ?? 0).getTime());

  let timezone = 'UTC';
  try {
    timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    timezone = 'UTC';
  }

  return {
    local_iso: now.toISOString(),
    timezone,
    today_tasks: todayTasks.slice(0, 15).map((t) => toSnapshotItem(t, now)),
    pending_tasks: pending.slice(0, 20).map((t) => toSnapshotItem(t, now)),
    completed_tasks: completed.slice(0, 10).map((t) => toSnapshotItem(t, now)),
    overdue_tasks: overdue.slice(0, 15).map((t) => toSnapshotItem(t, now)),
    upcoming_deadlines: upcoming.slice(0, 12).map((t) => toSnapshotItem(t, now)),
    progress: {
      completed_today: analytics.daily.completedToday,
      pending_total: analytics.daily.pendingTotal,
      overdue_count: analytics.daily.overdueCount,
      due_today_count: analytics.daily.dueTodayCount,
      completion_rate: analytics.daily.completionRate,
      planned_minutes_today: analytics.daily.plannedMinutesToday,
      completed_minutes_today: analytics.daily.completedMinutesToday,
      streak_days: analytics.weekly.streakDays,
      weekly_completed_7d: analytics.weekly.totalCompleted7d,
    },
    preferences: {
      reminders_enabled: prefs.remindersEnabled,
      deadline_alerts_enabled: prefs.deadlineAlertsEnabled,
      deadline_lead_minutes: prefs.deadlineLeadMinutes,
      morning_briefing_enabled: prefs.morningBriefingEnabled,
      morning_briefing_time: prefs.morningBriefingTime,
      evening_review_enabled: prefs.eveningReviewEnabled,
      evening_review_time: prefs.eveningReviewTime,
      quiet_hours_enabled: prefs.quietHoursEnabled,
      quiet_hours_start: prefs.quietHoursStart,
      quiet_hours_end: prefs.quietHoursEnd,
    },
  };
}

export async function buildContextSnapshot(
  engine: ITaskEngine = taskEngine,
  prefsRepo: PreferencesRepository = preferencesRepository,
  now: Date = new Date(),
): Promise<BackendContextSnapshot> {
  const [allTasks, analytics, prefs] = await Promise.all([
    engine.listTasks('all', 'smart', now),
    engine.getAnalyticsSummary(now),
    prefsRepo.getNotificationPreferences(),
  ]);

  return formatContextSnapshot(allTasks, analytics, prefs, now);
}
