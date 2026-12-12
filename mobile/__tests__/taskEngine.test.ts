import type { SQLiteBindValue } from 'expo-sqlite';

import type { SqliteExecutor } from '@/database/sqliteClient';
import {
  ReminderScheduler,
  type NotificationPlatformAdapter,
} from '@/engines/background/reminderScheduler';
import { PersistentDomainEventBus } from '@/engines/events/eventBus';
import { PreferencesRepository } from '@/engines/preferences/preferencesRepository';
import { SqliteTaskEngine } from '@/engines/task/taskEngine';

interface StoredTaskRow {
  id: string;
  title: string;
  notes: string | null;
  category: string;
  priority: 'low' | 'medium' | 'high' | 'critical';
  status: 'pending' | 'completed';
  deadline: string | null;
  estimated_minutes: number | null;
  recurrence_rule: 'none' | 'daily' | 'weekdays' | 'weekly' | 'monthly';
  recurrence_interval: number;
  reminder_at: string | null;
  snoozed_until: string | null;
  reminder_notification_id: string | null;
  created_at: string;
  updated_at: string;
  completed_at: string | null;
}

interface StoredSubtaskRow {
  id: string;
  task_id: string;
  title: string;
  completed: number;
  sort_order: number;
  created_at: string;
  updated_at: string;
}

interface StoredReminderRow {
  id: string;
  task_id: string | null;
  kind: string;
  scheduled_for: string;
  notification_id: string | null;
  status: 'scheduled' | 'snoozed' | 'cancelled' | 'completed';
  dedupe_key: string;
  created_at: string;
  updated_at: string;
}

class InMemoryPhase2SqliteDriver implements SqliteExecutor {
  public tasks: StoredTaskRow[] = [];
  public subtasks: StoredSubtaskRow[] = [];
  public reminders: StoredReminderRow[] = [];
  public events: {
    id: string;
    type: string;
    entity_id: string | null;
    dedupe_key: string;
    payload_json: string;
    created_at: string;
    processed_at: string | null;
  }[] = [];
  public prefs = new Map<string, string>();

  async execAsync(): Promise<void> {
    return;
  }

  async runAsync(source: string, ...params: SQLiteBindValue[]): Promise<{ changes: number }> {
    if (source.startsWith('INSERT INTO tasks')) {
      const [
        id,
        title,
        notes,
        category,
        priority,
        status,
        deadline,
        estimated_minutes,
        recurrence_rule,
        recurrence_interval,
        reminder_at,
        created_at,
        updated_at,
      ] = params as [
        string,
        string,
        string | null,
        string,
        StoredTaskRow['priority'],
        StoredTaskRow['status'],
        string | null,
        number | null,
        StoredTaskRow['recurrence_rule'],
        number,
        string | null,
        string,
        string,
      ];
      this.tasks.push({
        id,
        title,
        notes,
        category,
        priority,
        status,
        deadline,
        estimated_minutes,
        recurrence_rule,
        recurrence_interval,
        reminder_at,
        snoozed_until: null,
        reminder_notification_id: null,
        created_at,
        updated_at,
        completed_at: null,
      });
      return { changes: 1 };
    }

    if (source.startsWith('INSERT INTO subtasks')) {
      const [id, task_id, title, sort_order, created_at, updated_at] = params as [
        string,
        string,
        string,
        number,
        string,
        string,
      ];
      this.subtasks.push({
        id,
        task_id,
        title,
        completed: 0,
        sort_order,
        created_at,
        updated_at,
      });
      return { changes: 1 };
    }

    if (source.startsWith('UPDATE subtasks SET completed')) {
      const [completed, updated_at, id] = params as [number, string, string];
      const target = this.subtasks.find((s) => s.id === id);
      if (!target) return { changes: 0 };
      target.completed = completed;
      target.updated_at = updated_at;
      return { changes: 1 };
    }

    if (source.startsWith('DELETE FROM subtasks WHERE task_id = ?')) {
      const [taskId] = params as [string];
      const before = this.subtasks.length;
      this.subtasks = this.subtasks.filter((s) => s.task_id !== taskId);
      return { changes: before - this.subtasks.length };
    }

    if (source.startsWith('DELETE FROM subtasks WHERE id = ?')) {
      const [id] = params as [string];
      const before = this.subtasks.length;
      this.subtasks = this.subtasks.filter((s) => s.id !== id);
      return { changes: before - this.subtasks.length };
    }

    if (source.startsWith('UPDATE tasks SET reminder_notification_id = NULL WHERE id = ?')) {
      const [id] = params as [string];
      const target = this.tasks.find((t) => t.id === id);
      if (target) target.reminder_notification_id = null;
      return { changes: target ? 1 : 0 };
    }

    if (source.startsWith('UPDATE tasks SET reminder_notification_id = ? WHERE id = ?')) {
      const [notifId, id] = params as [string | null, string];
      const target = this.tasks.find((t) => t.id === id);
      if (target) target.reminder_notification_id = notifId;
      return { changes: target ? 1 : 0 };
    }

    if (source.startsWith('UPDATE tasks SET reminder_at = ?, snoozed_until = ?, updated_at = ? WHERE id = ?')) {
      const [reminderAt, snoozedUntil, updatedAt, id] = params as [string, string, string, string];
      const target = this.tasks.find((t) => t.id === id);
      if (!target) return { changes: 0 };
      target.reminder_at = reminderAt;
      target.snoozed_until = snoozedUntil;
      target.updated_at = updatedAt;
      return { changes: 1 };
    }

    if (source.startsWith('UPDATE tasks SET reminder_at = NULL')) {
      const [updatedAt, id] = params as [string, string];
      const target = this.tasks.find((t) => t.id === id);
      if (!target) return { changes: 0 };
      target.reminder_at = null;
      target.snoozed_until = null;
      target.reminder_notification_id = null;
      target.updated_at = updatedAt;
      return { changes: 1 };
    }

    if (source.startsWith('UPDATE tasks SET status = ?')) {
      const [status, updatedAt, completedAt, id] = params as [
        StoredTaskRow['status'],
        string,
        string | null,
        string,
      ];
      const target = this.tasks.find((t) => t.id === id);
      if (!target) return { changes: 0 };
      target.status = status;
      target.updated_at = updatedAt;
      target.completed_at = completedAt;
      return { changes: 1 };
    }

    if (source.startsWith('UPDATE tasks SET')) {
      const [
        title,
        notes,
        category,
        priority,
        deadline,
        estimated_minutes,
        recurrence_rule,
        recurrence_interval,
        reminder_at,
        snoozed_until,
        updated_at,
        id,
      ] = params as [
        string,
        string | null,
        string,
        StoredTaskRow['priority'],
        string | null,
        number | null,
        StoredTaskRow['recurrence_rule'],
        number,
        string | null,
        string | null,
        string,
        string,
      ];
      const target = this.tasks.find((t) => t.id === id);
      if (!target) return { changes: 0 };
      Object.assign(target, {
        title,
        notes,
        category,
        priority,
        deadline,
        estimated_minutes,
        recurrence_rule,
        recurrence_interval,
        reminder_at,
        snoozed_until,
        updated_at,
      });
      return { changes: 1 };
    }

    if (source.startsWith('DELETE FROM tasks')) {
      const [id] = params as [string];
      const before = this.tasks.length;
      this.tasks = this.tasks.filter((t) => t.id !== id);
      return { changes: before - this.tasks.length };
    }

    if (source.startsWith('INSERT INTO reminders')) {
      const [id, taskId, kind, scheduledFor, notificationId, status, dedupeKey, createdAt, updatedAt] =
        params as [
          string,
          string | null,
          string,
          string,
          string | null,
          StoredReminderRow['status'],
          string,
          string,
          string,
        ];
      const existing = this.reminders.find((r) => r.dedupe_key === dedupeKey);
      if (existing) {
        existing.scheduled_for = scheduledFor;
        existing.notification_id = notificationId;
        existing.status = status;
        existing.updated_at = updatedAt;
      } else {
        this.reminders.push({
          id,
          task_id: taskId,
          kind,
          scheduled_for: scheduledFor,
          notification_id: notificationId,
          status,
          dedupe_key: dedupeKey,
          created_at: createdAt,
          updated_at: updatedAt,
        });
      }
      return { changes: 1 };
    }

    if (source.startsWith('UPDATE reminders SET status = ?')) {
      const [status, updatedAt, taskId] = params as [
        StoredReminderRow['status'],
        string,
        string,
      ];
      let changes = 0;
      for (const rem of this.reminders) {
        if (rem.task_id === taskId && (rem.status === 'scheduled' || rem.status === 'snoozed')) {
          rem.status = status;
          rem.notification_id = null;
          rem.updated_at = updatedAt;
          changes += 1;
        }
      }
      return { changes };
    }

    if (source.startsWith('INSERT OR IGNORE INTO domain_events')) {
      const [id, type, entity_id, dedupe_key, payload_json, created_at] = params as [
        string,
        string,
        string | null,
        string,
        string,
        string,
      ];
      if (this.events.some((e) => e.dedupe_key === dedupe_key)) {
        return { changes: 0 };
      }
      this.events.push({
        id,
        type,
        entity_id,
        dedupe_key,
        payload_json,
        created_at,
        processed_at: null,
      });
      return { changes: 1 };
    }

    if (source.startsWith('INSERT INTO preferences')) {
      const [key, value_json] = params as [string, string];
      this.prefs.set(key, value_json);
      return { changes: 1 };
    }

    return { changes: 0 };
  }

  async getAllAsync<T>(source: string, ...params: SQLiteBindValue[]): Promise<T[]> {
    if (source === 'SELECT * FROM tasks') {
      return [...this.tasks] as unknown as T[];
    }
    if (source.startsWith('SELECT * FROM subtasks WHERE task_id = ?')) {
      const [taskId] = params as [string];
      return this.subtasks.filter((s) => s.task_id === taskId) as unknown as T[];
    }
    if (source.startsWith('SELECT * FROM subtasks')) {
      return [...this.subtasks] as unknown as T[];
    }
    if (source.startsWith('SELECT sort_order FROM subtasks')) {
      const [taskId] = params as [string];
      return this.subtasks
        .filter((s) => s.task_id === taskId)
        .sort((a, b) => b.sort_order - a.sort_order)
        .slice(0, 1) as unknown as T[];
    }
    if (source.startsWith('SELECT * FROM reminders WHERE task_id = ?')) {
      const [taskId] = params as [string];
      return this.reminders.filter(
        (r) => r.task_id === taskId && (r.status === 'scheduled' || r.status === 'snoozed'),
      ) as unknown as T[];
    }
    if (source.startsWith('SELECT * FROM domain_events')) {
      return [...this.events] as unknown as T[];
    }
    return [];
  }

  async getFirstAsync<T>(source: string, ...params: SQLiteBindValue[]): Promise<T | null> {
    if (source.startsWith('SELECT * FROM tasks WHERE id = ?')) {
      const [id] = params as [string];
      return (this.tasks.find((t) => t.id === id) ?? null) as unknown as T | null;
    }
    if (source.startsWith('SELECT * FROM subtasks WHERE id = ?')) {
      const [id] = params as [string];
      return (this.subtasks.find((s) => s.id === id) ?? null) as unknown as T | null;
    }
    if (source.startsWith('SELECT * FROM reminders WHERE dedupe_key = ?')) {
      const [dedupeKey] = params as [string];
      return (this.reminders.find((r) => r.dedupe_key === dedupeKey) ?? null) as unknown as T | null;
    }
    if (source.startsWith('SELECT * FROM domain_events WHERE dedupe_key = ?')) {
      const [dedupeKey] = params as [string];
      return (this.events.find((e) => e.dedupe_key === dedupeKey) ?? null) as unknown as T | null;
    }
    if (source.startsWith('SELECT value_json FROM preferences WHERE key = ?')) {
      const [key] = params as [string];
      const val = this.prefs.get(key);
      return (val ? { value_json: val } : null) as unknown as T | null;
    }
    return null;
  }
}

function makeMockNotificationAdapter() {
  let seq = 1;
  const scheduled: { id: string; date?: Date; hour?: number; minute?: number; title: string }[] = [];
  const cancelled: string[] = [];

  const adapter: NotificationPlatformAdapter = {
    configureForegroundHandler: jest.fn(),
    setupChannelsAndCategories: jest.fn(async () => undefined),
    getPermissionStatus: jest.fn(async () => 'granted'),
    requestPermissions: jest.fn(async () => 'granted'),
    scheduleAtDate: jest.fn(async (params) => {
      const id = `notif-${seq++}`;
      scheduled.push({ id, date: params.date, title: params.title });
      return id;
    }),
    scheduleDaily: jest.fn(async (params) => {
      const id = `daily-${seq++}`;
      scheduled.push({ id, hour: params.hour, minute: params.minute, title: params.title });
      return id;
    }),
    cancel: jest.fn(async (id: string) => {
      cancelled.push(id);
    }),
  };

  return { adapter, scheduled, cancelled };
}

describe('Phase 2 SqliteTaskEngine', () => {
  it('supports editing, subtasks, recurring completion, reminder snooze/cancel, and analytics', async () => {
    const driver = new InMemoryPhase2SqliteDriver();
    const { adapter, scheduled, cancelled } = makeMockNotificationAdapter();
    const prefsRepo = new PreferencesRepository(async () => driver);
    await prefsRepo.updateNotificationPreferences({ quietHoursEnabled: false });

    const scheduler = new ReminderScheduler(
      async () => driver,
      adapter,
      () => prefsRepo.getNotificationPreferences(),
    );
    const eventBus = new PersistentDomainEventBus(async () => driver);
    const engine = new SqliteTaskEngine(async () => driver, scheduler, eventBus, prefsRepo);

    const futureReminder = new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString();
    const futureDeadline = new Date(Date.now() + 3 * 60 * 60 * 1000).toISOString();

    const created = await engine.createTask({
      title: 'Daily standup prep',
      category: 'work',
      priority: 'high',
      estimatedMinutes: 15,
      deadline: futureDeadline,
      reminderAt: futureReminder,
      recurrenceRule: 'daily',
      subtasks: ['Check blockers', 'Review PRs'],
    });

    expect(created.subtasks).toHaveLength(2);
    expect(created.reminderNotificationId).toBeTruthy();
    expect(scheduled.length).toBeGreaterThanOrEqual(1);

    // Edit task
    const edited = await engine.updateTask(created.id, {
      title: 'Updated standup prep',
      priority: 'critical',
      estimatedMinutes: 30,
    });
    expect(edited?.title).toBe('Updated standup prep');
    expect(edited?.priority).toBe('critical');

    // Toggle subtask
    const toggledSub = await engine.toggleSubtask(created.subtasks[0].id);
    expect(toggledSub?.completed).toBe(true);

    // Snooze reminder
    const snoozed = await engine.snoozeTaskReminder(created.id, 15);
    expect(snoozed?.snoozedUntil).not.toBeNull();
    expect(cancelled.length).toBeGreaterThanOrEqual(1);

    // Complete recurring task -> cancels active reminders and spawns next occurrence
    const completed = await engine.toggleTaskCompletion(created.id);
    expect(completed?.status).toBe('completed');

    const pendingAfterRecurrence = await engine.listTasks('pending');
    expect(pendingAfterRecurrence).toHaveLength(1);
    expect(pendingAfterRecurrence[0].id).not.toBe(created.id);
    expect(pendingAfterRecurrence[0].title).toBe('Updated standup prep');
    expect(pendingAfterRecurrence[0].subtasks.every((s) => !s.completed)).toBe(true);

    // Analytics reflects completed task and pending recurrence
    const analytics = await engine.getAnalyticsSummary();
    expect(analytics.daily.completedToday).toBe(1);
    expect(analytics.daily.completedMinutesToday).toBe(30);
    expect(analytics.weekly.totalCompleted7d).toBe(1);
    expect(analytics.weekly.streakDays).toBe(1);

    // Delete spawned task cancels its reminder too
    const nextTaskId = pendingAfterRecurrence[0].id;
    const deleted = await engine.deleteTask(nextTaskId);
    expect(deleted).toBe(true);

    const events = await eventBus.listRecentEvents(20);
    const eventTypes = new Set(events.map((e) => e.type));
    expect(eventTypes.has('TASK_CREATED')).toBe(true);
    expect(eventTypes.has('TASK_UPDATED')).toBe(true);
    expect(eventTypes.has('TASK_SNOOZED')).toBe(true);
    expect(eventTypes.has('TASK_COMPLETED')).toBe(true);
  });

  it('detects overdue tasks, ranks by smart prioritization, and prevents duplicate events', async () => {
    const driver = new InMemoryPhase2SqliteDriver();
    const { adapter } = makeMockNotificationAdapter();
    const prefsRepo = new PreferencesRepository(async () => driver);
    const scheduler = new ReminderScheduler(
      async () => driver,
      adapter,
      () => prefsRepo.getNotificationPreferences(),
    );
    const eventBus = new PersistentDomainEventBus(async () => driver);
    const engine = new SqliteTaskEngine(async () => driver, scheduler, eventBus, prefsRepo);

    const now = new Date('2026-12-05T12:00:00.000Z');
    const overdueIso = new Date('2026-12-05T10:00:00.000Z').toISOString();
    // Use far-future date so createTask() does not treat the fixture as already overdue on later dates.
    const laterIso = new Date('2099-01-01T15:00:00.000Z').toISOString();

    await engine.createTask({
      title: 'Low later task',
      priority: 'low',
      deadline: laterIso,
      estimatedMinutes: 60,
    });
    const overdueTask = await engine.createTask({
      title: 'Overdue critical task',
      priority: 'high',
      deadline: overdueIso,
      estimatedMinutes: 15,
    });

    await engine.syncDeadlineAndReminderStates(now);
    await engine.syncDeadlineAndReminderStates(now);

    const overdueEvents = driver.events.filter((e) => e.type === 'TASK_OVERDUE');
    expect(overdueEvents).toHaveLength(1);

    const ranked = await engine.getPrioritizedTasks(now);
    expect(ranked[0].task.id).toBe(overdueTask.id);
    expect(ranked[0].isOverdue).toBe(true);
    expect(ranked[0].reason).toContain('Overdue');
  });
});
