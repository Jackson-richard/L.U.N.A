import { isWithinQuietHours, isWithinTimeWindow, shiftPastQuietHours } from '@/core/dateTime';
import type {
  LunaEventType,
  NotificationPreferences,
  ProactiveCategoryKey,
  ProactiveFollowUpRecord,
  ProactivePreferences,
  TaskItem,
} from '@/core/types';
import { getLunaDatabase, type SqliteExecutor } from '@/database/sqliteClient';

interface FollowUpRow {
  id: string;
  task_id: string;
  trigger_event_type: LunaEventType;
  category: ProactiveCategoryKey;
  next_run_at: string;
  attempt_count: number;
  max_attempts: number;
  status: ProactiveFollowUpRecord['status'];
  last_reason: string;
  dedupe_key: string;
  created_at: string;
  updated_at: string;
}

function mapFollowUpRow(row: FollowUpRow): ProactiveFollowUpRecord {
  return {
    id: row.id,
    taskId: row.task_id,
    triggerEventType: row.trigger_event_type,
    category: row.category,
    nextRunAt: row.next_run_at,
    attemptCount: row.attempt_count,
    maxAttempts: row.max_attempts,
    status: row.status,
    lastReason: row.last_reason,
    dedupeKey: row.dedupe_key,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export class FollowUpManager {
  constructor(private readonly getDb: () => Promise<SqliteExecutor> = getLunaDatabase) {}

  async scheduleFollowUp(params: {
    task: TaskItem;
    triggerEventType: LunaEventType;
    category: ProactiveCategoryKey;
    reason: string;
    proactivePrefs: ProactivePreferences;
    notificationPrefs: NotificationPreferences;
    delayMinutes?: number;
    now?: Date;
  }): Promise<ProactiveFollowUpRecord | null> {
    if (params.task.status !== 'pending' || params.proactivePrefs.maxFollowUpsPerTask <= 0) {
      return null;
    }

    const now = params.now ?? new Date();
    const delayMins = Math.max(
      15,
      params.delayMinutes ?? params.proactivePrefs.followUpFrequencyMinutes,
    );
    let candidate = new Date(now.getTime() + delayMins * 60_000);
    if (isWithinQuietHours(candidate, params.notificationPrefs)) {
      candidate = shiftPastQuietHours(candidate, params.notificationPrefs);
    }
    if (
      params.proactivePrefs.sleepScheduleEnabled &&
      isWithinTimeWindow(candidate, params.proactivePrefs.sleepStart, params.proactivePrefs.sleepEnd)
    ) {
      candidate = shiftPastQuietHours(candidate, {
        quietHoursEnabled: true,
        quietHoursStart: params.proactivePrefs.sleepStart,
        quietHoursEnd: params.proactivePrefs.sleepEnd,
      });
    }

    const dedupeKey = `followup:${params.task.id}:${params.triggerEventType}`;
    const db = await this.getDb();
    const existing = await db.getFirstAsync<FollowUpRow>(
      'SELECT * FROM proactive_follow_ups WHERE dedupe_key = ?',
      dedupeKey,
    );

    if (existing && (existing.status === 'exhausted' || existing.status === 'cancelled')) {
      return mapFollowUpRow(existing);
    }
    if (existing && existing.status === 'scheduled') {
      return mapFollowUpRow(existing);
    }

    const id = existing?.id ?? `pfup-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const nowIso = now.toISOString();

    await db.runAsync(
      `INSERT INTO proactive_follow_ups (
        id, task_id, trigger_event_type, category, next_run_at, attempt_count,
        max_attempts, status, last_reason, dedupe_key, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, 0, ?, 'scheduled', ?, ?, ?, ?)
      ON CONFLICT(dedupe_key) DO UPDATE SET
        next_run_at = excluded.next_run_at,
        max_attempts = excluded.max_attempts,
        status = 'scheduled',
        last_reason = excluded.last_reason,
        updated_at = excluded.updated_at`,
      id,
      params.task.id,
      params.triggerEventType,
      params.category,
      candidate.toISOString(),
      params.proactivePrefs.maxFollowUpsPerTask,
      params.reason,
      dedupeKey,
      existing?.created_at ?? nowIso,
      nowIso,
    );

    const saved = await db.getFirstAsync<FollowUpRow>(
      'SELECT * FROM proactive_follow_ups WHERE dedupe_key = ?',
      dedupeKey,
    );
    return saved ? mapFollowUpRow(saved) : null;
  }

  async listDueFollowUps(now: Date = new Date()): Promise<ProactiveFollowUpRecord[]> {
    const db = await this.getDb();
    const rows = await db.getAllAsync<FollowUpRow>(
      `SELECT * FROM proactive_follow_ups
       WHERE status = 'scheduled' AND next_run_at <= ?
       ORDER BY next_run_at ASC`,
      now.toISOString(),
    );
    return rows.map(mapFollowUpRow);
  }

  async markAttempted(
    followUpId: string,
    proactivePrefs: ProactivePreferences,
    notificationPrefs: NotificationPreferences,
    now: Date = new Date(),
  ): Promise<ProactiveFollowUpRecord | null> {
    const db = await this.getDb();
    const row = await db.getFirstAsync<FollowUpRow>(
      'SELECT * FROM proactive_follow_ups WHERE id = ?',
      followUpId,
    );
    if (!row) return null;

    const nextAttempts = row.attempt_count + 1;
    const exhausted = nextAttempts >= row.max_attempts;
    let nextRun = new Date(
      now.getTime() + Math.max(15, proactivePrefs.followUpFrequencyMinutes) * 60_000,
    );
    if (isWithinQuietHours(nextRun, notificationPrefs)) {
      nextRun = shiftPastQuietHours(nextRun, notificationPrefs);
    }

    await db.runAsync(
      `UPDATE proactive_follow_ups
       SET attempt_count = ?, status = ?, next_run_at = ?, updated_at = ?
       WHERE id = ?`,
      nextAttempts,
      exhausted ? 'exhausted' : 'scheduled',
      nextRun.toISOString(),
      now.toISOString(),
      followUpId,
    );

    const updated = await db.getFirstAsync<FollowUpRow>(
      'SELECT * FROM proactive_follow_ups WHERE id = ?',
      followUpId,
    );
    return updated ? mapFollowUpRow(updated) : null;
  }

  async cancelFollowUpsForTask(taskId: string): Promise<void> {
    const db = await this.getDb();
    await db.runAsync(
      `UPDATE proactive_follow_ups
       SET status = 'cancelled', updated_at = ?
       WHERE task_id = ? AND status = 'scheduled'`,
      new Date().toISOString(),
      taskId,
    );
  }

  async listActiveFollowUps(): Promise<ProactiveFollowUpRecord[]> {
    const db = await this.getDb();
    const rows = await db.getAllAsync<FollowUpRow>(
      `SELECT * FROM proactive_follow_ups WHERE status = 'scheduled' ORDER BY next_run_at ASC`,
    );
    return rows.map(mapFollowUpRow);
  }
}
