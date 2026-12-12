import {
  computeNextRecurrenceIso,
  isApproachingDeadline,
  isOverdueDeadline,
} from '@/core/dateTime';
import type {
  CreateTaskInput,
  EngineModule,
  NotificationPreferences,
  PrioritizedTask,
  SubtaskItem,
  TaskAnalyticsSummary,
  TaskCategory,
  TaskFilter,
  TaskItem,
  TaskPriority,
  TaskProgressSummary,
  TaskRecurrenceRule,
  TaskSortMode,
  TaskStatus,
  UpdateTaskInput,
} from '@/core/types';
import { getLunaDatabase, type SqliteExecutor } from '@/database/sqliteClient';
import {
  reminderScheduler,
  type ReminderScheduler,
} from '@/engines/background/reminderScheduler';
import { domainEventBus, type PersistentDomainEventBus } from '@/engines/events/eventBus';
import {
  preferencesRepository,
  type PreferencesRepository,
} from '@/engines/preferences/preferencesRepository';
import { computeTaskAnalytics } from './analytics';
import { prioritizeTasks } from './prioritization';

interface TaskRow {
  id: string;
  title: string;
  notes: string | null;
  category: TaskCategory | null;
  priority: TaskPriority;
  status: TaskStatus;
  deadline: string | null;
  estimated_minutes: number | null;
  recurrence_rule: TaskRecurrenceRule | null;
  recurrence_interval: number | null;
  reminder_at: string | null;
  snoozed_until: string | null;
  reminder_notification_id: string | null;
  created_at: string;
  updated_at: string;
  completed_at: string | null;
}

interface SubtaskRow {
  id: string;
  task_id: string;
  title: string;
  completed: number;
  sort_order: number;
  created_at: string;
  updated_at: string;
}

export interface ITaskEngine extends EngineModule {
  listTasks(filter?: TaskFilter, sortMode?: TaskSortMode, now?: Date): Promise<TaskItem[]>;
  getTaskById(id: string): Promise<TaskItem | null>;
  createTask(input: CreateTaskInput): Promise<TaskItem>;
  updateTask(id: string, patch: UpdateTaskInput): Promise<TaskItem | null>;
  toggleTaskCompletion(id: string, now?: Date): Promise<TaskItem | null>;
  reopenTask(id: string, now?: Date): Promise<TaskItem | null>;
  rescheduleTask(
    id: string,
    newDeadline: string,
    newReminderAt?: string | null,
  ): Promise<TaskItem | null>;
  deleteTask(id: string): Promise<boolean>;
  addSubtask(taskId: string, title: string): Promise<SubtaskItem>;
  toggleSubtask(subtaskId: string): Promise<SubtaskItem | null>;
  deleteSubtask(subtaskId: string): Promise<boolean>;
  snoozeTaskReminder(taskId: string, minutes: number, now?: Date): Promise<TaskItem | null>;
  cancelTaskReminder(taskId: string): Promise<TaskItem | null>;
  syncDeadlineAndReminderStates(now?: Date): Promise<void>;
  resyncPendingTaskReminders(prefs: NotificationPreferences, now?: Date): Promise<void>;
  getPrioritizedTasks(now?: Date): Promise<PrioritizedTask[]>;
  getAnalyticsSummary(now?: Date): Promise<TaskAnalyticsSummary>;
  getProgressSummary(now?: Date): Promise<TaskProgressSummary>;
}

function mapSubtaskRow(row: SubtaskRow): SubtaskItem {
  return {
    id: row.id,
    taskId: row.task_id,
    title: row.title,
    completed: Boolean(row.completed),
    sortOrder: row.sort_order,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapRowToTask(row: TaskRow, subtasks: SubtaskItem[] = []): TaskItem {
  return {
    id: row.id,
    title: row.title,
    notes: row.notes,
    category: row.category ?? 'general',
    priority: row.priority,
    status: row.status,
    deadline: row.deadline,
    estimatedMinutes: row.estimated_minutes ?? null,
    recurrenceRule: row.recurrence_rule ?? 'none',
    recurrenceInterval: row.recurrence_interval ?? 1,
    reminderAt: row.reminder_at ?? null,
    snoozedUntil: row.snoozed_until ?? null,
    reminderNotificationId: row.reminder_notification_id ?? null,
    subtasks,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    completedAt: row.completed_at,
  };
}

function generateId(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

const PRIORITY_RANK: Record<TaskPriority, number> = {
  critical: 0,
  high: 1,
  medium: 2,
  low: 3,
};

export class SqliteTaskEngine implements ITaskEngine {
  readonly id = 'task' as const;
  readonly name = 'Task Engine';
  readonly readiness = 'active_local' as const;
  readonly summary =
    'Intelligent local SQLite task, subtask, recurrence, analytics, and reminder engine.';

  constructor(
    private readonly getDb: () => Promise<SqliteExecutor> = getLunaDatabase,
    private readonly scheduler: ReminderScheduler = reminderScheduler,
    private readonly eventBus: PersistentDomainEventBus = domainEventBus,
    private readonly prefsRepo: PreferencesRepository = preferencesRepository,
  ) {}

  private async hydrateTasks(rows: TaskRow[]): Promise<TaskItem[]> {
    if (rows.length === 0) {
      return [];
    }
    const db = await this.getDb();
    const subtaskRows = await db.getAllAsync<SubtaskRow>(
      'SELECT * FROM subtasks ORDER BY sort_order ASC, created_at ASC',
    );
    const byTaskId = new Map<string, SubtaskItem[]>();
    for (const row of subtaskRows) {
      const list = byTaskId.get(row.task_id) ?? [];
      list.push(mapSubtaskRow(row));
      byTaskId.set(row.task_id, list);
    }
    return rows.map((row) => mapRowToTask(row, byTaskId.get(row.id) ?? []));
  }

  async getTaskById(id: string): Promise<TaskItem | null> {
    const db = await this.getDb();
    const row = await db.getFirstAsync<TaskRow>('SELECT * FROM tasks WHERE id = ?', id);
    if (!row) {
      return null;
    }
    const subtasks = await db.getAllAsync<SubtaskRow>(
      'SELECT * FROM subtasks WHERE task_id = ? ORDER BY sort_order ASC, created_at ASC',
      id,
    );
    return mapRowToTask(row, subtasks.map(mapSubtaskRow));
  }

  async listTasks(
    filter: TaskFilter = 'all',
    sortMode: TaskSortMode = 'smart',
    now: Date = new Date(),
  ): Promise<TaskItem[]> {
    const db = await this.getDb();
    const rows = await db.getAllAsync<TaskRow>('SELECT * FROM tasks');
    const allTasks = await this.hydrateTasks(rows);

    let filtered: TaskItem[];
    if (filter === 'all') {
      filtered = allTasks;
    } else if (filter === 'overdue') {
      filtered = allTasks.filter((t) => isOverdueDeadline(t.deadline, t.status, now));
    } else {
      filtered = allTasks.filter((t) => t.status === filter);
    }

    if (sortMode === 'smart') {
      const prefs = await this.prefsRepo.getNotificationPreferences();
      return prioritizeTasks(filtered, now, prefs.deadlineLeadMinutes).map((p) => p.task);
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
  }

  private async scheduleAssociatedReminders(
    task: TaskItem,
    prefs: NotificationPreferences,
    now: Date = new Date(),
  ): Promise<TaskItem> {
    const db = await this.getDb();
    let activeNotifId: string | null = task.reminderNotificationId;

    if (task.reminderAt && task.status === 'pending') {
      const record = await this.scheduler.scheduleTaskReminder(task, task.reminderAt, {
        kind: 'task_reminder',
        status: task.snoozedUntil ? 'snoozed' : 'scheduled',
        now,
      });
      activeNotifId = record?.notificationId ?? null;
      await db.runAsync(
        'UPDATE tasks SET reminder_notification_id = ? WHERE id = ?',
        activeNotifId,
        task.id,
      );
    } else {
      await this.scheduler.cancelTaskReminders(task.id, 'cancelled');
      activeNotifId = null;
      await db.runAsync(
        'UPDATE tasks SET reminder_notification_id = NULL WHERE id = ?',
        task.id,
      );
    }

    if (
      task.deadline &&
      task.status === 'pending' &&
      prefs.remindersEnabled &&
      prefs.deadlineAlertsEnabled
    ) {
      const deadlineMs = new Date(task.deadline).getTime();
      if (!Number.isNaN(deadlineMs)) {
        const alertAtMs = deadlineMs - prefs.deadlineLeadMinutes * 60 * 1000;
        if (alertAtMs > now.getTime()) {
          await this.scheduler.scheduleTaskReminder(task, new Date(alertAtMs).toISOString(), {
            kind: 'deadline_approaching',
            status: 'scheduled',
            now,
          });
        } else {
          await this.scheduler.cancelReminderByDedupeKey(
            `deadline_approaching:${task.id}`,
            'cancelled',
          );
        }
      }
    } else {
      await this.scheduler.cancelReminderByDedupeKey(
        `deadline_approaching:${task.id}`,
        task.status === 'completed' ? 'completed' : 'cancelled',
      );
    }

    return {
      ...task,
      reminderNotificationId: activeNotifId,
    };
  }

  async createTask(input: CreateTaskInput): Promise<TaskItem> {
    const title = input.title.trim();
    if (!title) {
      throw new Error('Task title cannot be empty.');
    }

    const db = await this.getDb();
    const now = new Date();
    const nowIso = now.toISOString();
    const id = generateId('task');
    const category: TaskCategory = input.category ?? 'general';
    const estimatedMinutes =
      input.estimatedMinutes && input.estimatedMinutes > 0
        ? Math.round(input.estimatedMinutes)
        : null;
    const recurrenceRule: TaskRecurrenceRule = input.recurrenceRule ?? 'none';
    const recurrenceInterval = Math.max(1, Math.floor(input.recurrenceInterval ?? 1));
    const reminderAt = input.reminderAt ?? null;

    await db.runAsync(
      `INSERT INTO tasks (
        id, title, notes, category, priority, status, deadline,
        estimated_minutes, recurrence_rule, recurrence_interval,
        reminder_at, snoozed_until, reminder_notification_id,
        created_at, updated_at, completed_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, ?, NULL)`,
      id,
      title,
      input.notes?.trim() || null,
      category,
      input.priority,
      'pending',
      input.deadline ?? null,
      estimatedMinutes,
      recurrenceRule,
      recurrenceInterval,
      reminderAt,
      nowIso,
      nowIso,
    );

    const createdSubtasks: SubtaskItem[] = [];
    const cleanSubtasks = (input.subtasks ?? []).map((s) => s.trim()).filter(Boolean);
    for (let index = 0; index < cleanSubtasks.length; index += 1) {
      const subId = generateId('sub');
      await db.runAsync(
        `INSERT INTO subtasks (id, task_id, title, completed, sort_order, created_at, updated_at)
         VALUES (?, ?, ?, 0, ?, ?, ?)`,
        subId,
        id,
        cleanSubtasks[index],
        index,
        nowIso,
        nowIso,
      );
      createdSubtasks.push({
        id: subId,
        taskId: id,
        title: cleanSubtasks[index],
        completed: false,
        sortOrder: index,
        createdAt: nowIso,
        updatedAt: nowIso,
      });
    }

    const baseTask: TaskItem = {
      id,
      title,
      notes: input.notes?.trim() || null,
      category,
      priority: input.priority,
      status: 'pending',
      deadline: input.deadline ?? null,
      estimatedMinutes,
      recurrenceRule,
      recurrenceInterval,
      reminderAt,
      snoozedUntil: null,
      reminderNotificationId: null,
      subtasks: createdSubtasks,
      createdAt: nowIso,
      updatedAt: nowIso,
      completedAt: null,
    };

    const prefs = await this.prefsRepo.getNotificationPreferences();
    const scheduledTask = await this.scheduleAssociatedReminders(baseTask, prefs, now);

    await this.eventBus.emit({
      type: 'TASK_CREATED',
      entityId: scheduledTask.id,
      dedupeKey: `TASK_CREATED:${scheduledTask.id}`,
      payload: {
        taskId: scheduledTask.id,
        title: scheduledTask.title,
        priority: scheduledTask.priority,
        category: scheduledTask.category,
        deadline: scheduledTask.deadline,
      },
      createdAt: nowIso,
    });

    await this.syncDeadlineAndReminderStates(now);
    return scheduledTask;
  }

  async updateTask(id: string, patch: UpdateTaskInput): Promise<TaskItem | null> {
    const existing = await this.getTaskById(id);
    if (!existing) {
      return null;
    }

    const nextTitle = patch.title !== undefined ? patch.title.trim() : existing.title;
    if (!nextTitle) {
      throw new Error('Task title cannot be empty.');
    }

    const now = new Date();
    const nowIso = now.toISOString();
    const nextNotes = patch.notes !== undefined ? patch.notes?.trim() || null : existing.notes;
    const nextCategory = patch.category ?? existing.category;
    const nextPriority = patch.priority ?? existing.priority;
    const nextDeadline = patch.deadline !== undefined ? patch.deadline : existing.deadline;
    const nextEstimatedMinutes =
      patch.estimatedMinutes !== undefined
        ? patch.estimatedMinutes && patch.estimatedMinutes > 0
          ? Math.round(patch.estimatedMinutes)
          : null
        : existing.estimatedMinutes;
    const nextRecurrenceRule = patch.recurrenceRule ?? existing.recurrenceRule;
    const nextRecurrenceInterval =
      patch.recurrenceInterval !== undefined
        ? Math.max(1, Math.floor(patch.recurrenceInterval))
        : existing.recurrenceInterval;
    const nextReminderAt = patch.reminderAt !== undefined ? patch.reminderAt : existing.reminderAt;
    const nextSnoozedUntil = patch.reminderAt !== undefined ? null : existing.snoozedUntil;

    const db = await this.getDb();
    await db.runAsync(
      `UPDATE tasks SET
         title = ?, notes = ?, category = ?, priority = ?, deadline = ?,
         estimated_minutes = ?, recurrence_rule = ?, recurrence_interval = ?,
         reminder_at = ?, snoozed_until = ?, updated_at = ?
       WHERE id = ?`,
      nextTitle,
      nextNotes,
      nextCategory,
      nextPriority,
      nextDeadline,
      nextEstimatedMinutes,
      nextRecurrenceRule,
      nextRecurrenceInterval,
      nextReminderAt,
      nextSnoozedUntil,
      nowIso,
      id,
    );

    const updated = await this.getTaskById(id);
    if (!updated) {
      return null;
    }

    const prefs = await this.prefsRepo.getNotificationPreferences();
    const finalTask = await this.scheduleAssociatedReminders(updated, prefs, now);

    await this.eventBus.emit({
      type: 'TASK_UPDATED',
      entityId: finalTask.id,
      dedupeKey: `TASK_UPDATED:${finalTask.id}:${nowIso}`,
      payload: {
        taskId: finalTask.id,
        title: finalTask.title,
        priority: finalTask.priority,
        deadline: finalTask.deadline,
        reminderAt: finalTask.reminderAt,
      },
      createdAt: nowIso,
    });

    await this.syncDeadlineAndReminderStates(now);
    return finalTask;
  }

  async toggleTaskCompletion(id: string, now: Date = new Date()): Promise<TaskItem | null> {
    const existing = await this.getTaskById(id);
    if (!existing) {
      return null;
    }

    const db = await this.getDb();
    const nextStatus: TaskStatus = existing.status === 'pending' ? 'completed' : 'pending';
    const nowIso = now.toISOString();
    const nextCompletedAt = nextStatus === 'completed' ? nowIso : null;

    await db.runAsync(
      'UPDATE tasks SET status = ?, updated_at = ?, completed_at = ? WHERE id = ?',
      nextStatus,
      nowIso,
      nextCompletedAt,
      id,
    );

    if (nextStatus === 'completed') {
      await this.scheduler.cancelTaskReminders(id, 'completed');
      await db.runAsync(
        'UPDATE tasks SET reminder_notification_id = NULL WHERE id = ?',
        id,
      );

      await this.eventBus.emit({
        type: 'TASK_COMPLETED',
        entityId: id,
        dedupeKey: `TASK_COMPLETED:${id}:${nowIso}`,
        payload: {
          taskId: id,
          title: existing.title,
          category: existing.category,
          estimatedMinutes: existing.estimatedMinutes,
        },
        createdAt: nowIso,
      });

      if (existing.recurrenceRule !== 'none') {
        const nextDeadline = existing.deadline
          ? computeNextRecurrenceIso(
              existing.deadline,
              existing.recurrenceRule,
              existing.recurrenceInterval,
              now,
            )
          : null;
        const nextReminderAt = existing.reminderAt
          ? computeNextRecurrenceIso(
              existing.reminderAt,
              existing.recurrenceRule,
              existing.recurrenceInterval,
              now,
            )
          : null;

        await this.createTask({
          title: existing.title,
          notes: existing.notes,
          category: existing.category,
          priority: existing.priority,
          deadline: nextDeadline,
          estimatedMinutes: existing.estimatedMinutes,
          recurrenceRule: existing.recurrenceRule,
          recurrenceInterval: existing.recurrenceInterval,
          reminderAt: nextReminderAt,
          subtasks: existing.subtasks.map((st) => st.title),
        });
      }
    } else {
      const reopened = await this.getTaskById(id);
      if (reopened) {
        const prefs = await this.prefsRepo.getNotificationPreferences();
        await this.scheduleAssociatedReminders(reopened, prefs, now);
      }
    }

    return this.getTaskById(id);
  }

  async reopenTask(id: string, now: Date = new Date()): Promise<TaskItem | null> {
    const existing = await this.getTaskById(id);
    if (!existing) {
      return null;
    }
    if (existing.status === 'pending') {
      return existing;
    }
    return this.toggleTaskCompletion(id, now);
  }

  async rescheduleTask(
    id: string,
    newDeadline: string,
    newReminderAt?: string | null,
  ): Promise<TaskItem | null> {
    const existing = await this.getTaskById(id);
    if (!existing) {
      return null;
    }
    return this.updateTask(id, {
      deadline: newDeadline,
      reminderAt: newReminderAt !== undefined ? newReminderAt : existing.reminderAt,
    });
  }

  async deleteTask(id: string): Promise<boolean> {
    await this.scheduler.cancelTaskReminders(id, 'cancelled');
    const db = await this.getDb();
    // Clean up subtasks explicitly too for drivers without ON DELETE CASCADE enforcement
    await db.runAsync('DELETE FROM subtasks WHERE task_id = ?', id);
    const result = await db.runAsync('DELETE FROM tasks WHERE id = ?', id);
    return result.changes > 0;
  }

  async addSubtask(taskId: string, title: string): Promise<SubtaskItem> {
    const trimmed = title.trim();
    if (!trimmed) {
      throw new Error('Subtask title cannot be empty.');
    }
    const db = await this.getDb();
    const existing = await db.getAllAsync<{ sort_order: number }>(
      'SELECT sort_order FROM subtasks WHERE task_id = ? ORDER BY sort_order DESC LIMIT 1',
      taskId,
    );
    const nextOrder = existing.length > 0 ? existing[0].sort_order + 1 : 0;
    const nowIso = new Date().toISOString();
    const id = generateId('sub');

    await db.runAsync(
      `INSERT INTO subtasks (id, task_id, title, completed, sort_order, created_at, updated_at)
       VALUES (?, ?, ?, 0, ?, ?, ?)`,
      id,
      taskId,
      trimmed,
      nextOrder,
      nowIso,
      nowIso,
    );

    return {
      id,
      taskId,
      title: trimmed,
      completed: false,
      sortOrder: nextOrder,
      createdAt: nowIso,
      updatedAt: nowIso,
    };
  }

  async toggleSubtask(subtaskId: string): Promise<SubtaskItem | null> {
    const db = await this.getDb();
    const row = await db.getFirstAsync<SubtaskRow>(
      'SELECT * FROM subtasks WHERE id = ?',
      subtaskId,
    );
    if (!row) {
      return null;
    }
    const nextCompleted = row.completed ? 0 : 1;
    const nowIso = new Date().toISOString();
    await db.runAsync(
      'UPDATE subtasks SET completed = ?, updated_at = ? WHERE id = ?',
      nextCompleted,
      nowIso,
      subtaskId,
    );
    const updated = await db.getFirstAsync<SubtaskRow>(
      'SELECT * FROM subtasks WHERE id = ?',
      subtaskId,
    );
    return updated ? mapSubtaskRow(updated) : null;
  }

  async deleteSubtask(subtaskId: string): Promise<boolean> {
    const db = await this.getDb();
    const result = await db.runAsync('DELETE FROM subtasks WHERE id = ?', subtaskId);
    return result.changes > 0;
  }

  async snoozeTaskReminder(
    taskId: string,
    minutes: number,
    now: Date = new Date(),
  ): Promise<TaskItem | null> {
    const task = await this.getTaskById(taskId);
    if (!task || task.status === 'completed') {
      return null;
    }
    const safeMinutes = Math.max(1, Math.round(minutes));
    const snoozeTargetIso = new Date(now.getTime() + safeMinutes * 60 * 1000).toISOString();
    const nowIso = now.toISOString();

    const db = await this.getDb();
    await db.runAsync(
      'UPDATE tasks SET reminder_at = ?, snoozed_until = ?, updated_at = ? WHERE id = ?',
      snoozeTargetIso,
      snoozeTargetIso,
      nowIso,
      taskId,
    );

    const updated = await this.getTaskById(taskId);
    if (!updated) {
      return null;
    }

    const record = await this.scheduler.scheduleTaskReminder(updated, snoozeTargetIso, {
      kind: 'task_reminder',
      status: 'snoozed',
      now,
    });

    await db.runAsync(
      'UPDATE tasks SET reminder_notification_id = ? WHERE id = ?',
      record?.notificationId ?? null,
      taskId,
    );

    await this.eventBus.emit({
      type: 'TASK_SNOOZED',
      entityId: taskId,
      dedupeKey: `TASK_SNOOZED:${taskId}:${snoozeTargetIso}`,
      payload: {
        taskId,
        title: updated.title,
        snoozedUntil: snoozeTargetIso,
        minutes: safeMinutes,
      },
      createdAt: nowIso,
    });

    return this.getTaskById(taskId);
  }

  async cancelTaskReminder(taskId: string): Promise<TaskItem | null> {
    await this.scheduler.cancelTaskReminders(taskId, 'cancelled');
    const db = await this.getDb();
    await db.runAsync(
      'UPDATE tasks SET reminder_at = NULL, snoozed_until = NULL, reminder_notification_id = NULL, updated_at = ? WHERE id = ?',
      new Date().toISOString(),
      taskId,
    );
    return this.getTaskById(taskId);
  }

  async syncDeadlineAndReminderStates(now: Date = new Date()): Promise<void> {
    const pendingTasks = await this.listTasks('pending', 'deadline', now);
    const prefs = await this.prefsRepo.getNotificationPreferences();
    const nowMs = now.getTime();
    const nowIso = now.toISOString();

    for (const task of pendingTasks) {
      if (isOverdueDeadline(task.deadline, task.status, now)) {
        await this.eventBus.emit({
          type: 'TASK_OVERDUE',
          entityId: task.id,
          dedupeKey: `TASK_OVERDUE:${task.id}:${task.deadline}`,
          payload: {
            taskId: task.id,
            title: task.title,
            deadline: task.deadline,
            priority: task.priority,
          },
          createdAt: nowIso,
        });
      } else if (isApproachingDeadline(task.deadline, task.status, prefs.deadlineLeadMinutes, now)) {
        await this.eventBus.emit({
          type: 'DEADLINE_APPROACHING',
          entityId: task.id,
          dedupeKey: `DEADLINE_APPROACHING:${task.id}:${task.deadline}`,
          payload: {
            taskId: task.id,
            title: task.title,
            deadline: task.deadline,
            leadMinutes: prefs.deadlineLeadMinutes,
          },
          createdAt: nowIso,
        });
      }

      if (task.reminderAt) {
        const reminderMs = new Date(task.reminderAt).getTime();
        if (!Number.isNaN(reminderMs) && reminderMs <= nowMs) {
          await this.eventBus.emit({
            type: 'REMINDER_DUE',
            entityId: task.id,
            dedupeKey: `REMINDER_DUE:${task.id}:${task.reminderAt}`,
            payload: {
              taskId: task.id,
              title: task.title,
              reminderAt: task.reminderAt,
            },
            createdAt: nowIso,
          });
        }
      }
    }
  }

  async resyncPendingTaskReminders(
    prefs: NotificationPreferences,
    now: Date = new Date(),
  ): Promise<void> {
    const pending = await this.listTasks('pending', 'deadline', now);
    for (const task of pending) {
      if (task.reminderAt || task.deadline) {
        await this.scheduleAssociatedReminders(task, prefs, now);
      }
    }
  }

  async getPrioritizedTasks(now: Date = new Date()): Promise<PrioritizedTask[]> {
    const prefs = await this.prefsRepo.getNotificationPreferences();
    const tasks = await this.listTasks('pending', 'smart', now);
    return prioritizeTasks(tasks, now, prefs.deadlineLeadMinutes);
  }

  async getAnalyticsSummary(now: Date = new Date()): Promise<TaskAnalyticsSummary> {
    const tasks = await this.listTasks('all', 'deadline', now);
    return computeTaskAnalytics(tasks, now);
  }

  async getProgressSummary(now: Date = new Date()): Promise<TaskProgressSummary> {
    const tasks = await this.listTasks('all', 'deadline', now);
    const total = tasks.length;
    const completed = tasks.filter((t) => t.status === 'completed').length;
    const pending = total - completed;
    const overdue = tasks.filter((t) => isOverdueDeadline(t.deadline, t.status, now)).length;
    const completionRate = total > 0 ? Math.round((completed / total) * 100) : 0;

    return {
      total,
      completed,
      pending,
      overdue,
      completionRate,
    };
  }
}

export const taskEngine: ITaskEngine = new SqliteTaskEngine();
