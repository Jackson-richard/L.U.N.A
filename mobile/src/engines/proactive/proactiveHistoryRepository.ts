import type {
  InterventionPriority,
  LunaEventType,
  ProactiveCategoryKey,
  ProactiveDeliveryChannel,
  ProactiveDeliveryStatus,
  ProactiveInterventionRecord,
} from '@/core/types';
import { getLunaDatabase, type SqliteExecutor } from '@/database/sqliteClient';

interface InterventionRow {
  id: string;
  event_id: string | null;
  event_type: LunaEventType;
  category: ProactiveCategoryKey;
  task_id: string | null;
  priority: InterventionPriority;
  reason: string;
  message: string;
  channel: ProactiveDeliveryChannel;
  status: ProactiveDeliveryStatus;
  dedupe_key: string;
  user_response: string | null;
  follow_up_status: 'none' | 'scheduled' | 'completed' | 'cancelled';
  used_ai: number;
  expires_at: string | null;
  created_at: string;
  updated_at: string;
}

function mapRow(row: InterventionRow): ProactiveInterventionRecord {
  return {
    id: row.id,
    eventId: row.event_id,
    eventType: row.event_type,
    category: row.category,
    taskId: row.task_id,
    priority: row.priority,
    reason: row.reason,
    message: row.message,
    channel: row.channel,
    status: row.status,
    dedupeKey: row.dedupe_key,
    userResponse: row.user_response,
    followUpStatus: row.follow_up_status,
    usedAi: Boolean(row.used_ai),
    expiresAt: row.expires_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export interface RecordInterventionInput {
  eventId?: string | null;
  eventType: LunaEventType;
  category: ProactiveCategoryKey;
  taskId?: string | null;
  priority: InterventionPriority;
  reason: string;
  message: string;
  channel: ProactiveDeliveryChannel;
  status: ProactiveDeliveryStatus;
  dedupeKey: string;
  followUpStatus?: 'none' | 'scheduled' | 'completed' | 'cancelled';
  usedAi?: boolean;
  expiresAt?: string | null;
  createdAt?: string;
}

export class ProactiveHistoryRepository {
  constructor(private readonly getDb: () => Promise<SqliteExecutor> = getLunaDatabase) {}

  async hasDedupeKey(dedupeKey: string): Promise<boolean> {
    const db = await this.getDb();
    const row = await db.getFirstAsync<{ id: string }>(
      'SELECT id FROM proactive_interventions WHERE dedupe_key = ?',
      dedupeKey,
    );
    return Boolean(row);
  }

  async recordIntervention(
    input: RecordInterventionInput,
  ): Promise<ProactiveInterventionRecord> {
    const db = await this.getDb();
    const existing = await db.getFirstAsync<InterventionRow>(
      'SELECT * FROM proactive_interventions WHERE dedupe_key = ?',
      input.dedupeKey,
    );
    if (existing) {
      return mapRow(existing);
    }

    const nowIso = input.createdAt ?? new Date().toISOString();
    const id = `pint-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

    await db.runAsync(
      `INSERT OR IGNORE INTO proactive_interventions (
        id, event_id, event_type, category, task_id, priority, reason, message,
        channel, status, dedupe_key, user_response, follow_up_status, used_ai,
        expires_at, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?)`,
      id,
      input.eventId ?? null,
      input.eventType,
      input.category,
      input.taskId ?? null,
      input.priority,
      input.reason,
      input.message,
      input.channel,
      input.status,
      input.dedupeKey,
      input.followUpStatus ?? 'none',
      input.usedAi ? 1 : 0,
      input.expiresAt ?? null,
      nowIso,
      nowIso,
    );

    const saved = await db.getFirstAsync<InterventionRow>(
      'SELECT * FROM proactive_interventions WHERE dedupe_key = ?',
      input.dedupeKey,
    );
    if (!saved) {
      throw new Error('Failed to persist proactive intervention record.');
    }
    return mapRow(saved);
  }

  async listRecentInterventions(limit = 25): Promise<ProactiveInterventionRecord[]> {
    const db = await this.getDb();
    const rows = await db.getAllAsync<InterventionRow>(
      'SELECT * FROM proactive_interventions ORDER BY created_at DESC LIMIT ?',
      limit,
    );
    return rows.map(mapRow);
  }

  async dismissIntervention(interventionId: string): Promise<ProactiveInterventionRecord | null> {
    const db = await this.getDb();
    const nowIso = new Date().toISOString();
    await db.runAsync(
      `UPDATE proactive_interventions
       SET status = 'dismissed', user_response = 'Dismissed by user', updated_at = ?
       WHERE id = ?`,
      nowIso,
      interventionId,
    );
    const updated = await db.getFirstAsync<InterventionRow>(
      'SELECT * FROM proactive_interventions WHERE id = ?',
      interventionId,
    );
    return updated ? mapRow(updated) : null;
  }

  async recordUserResponse(
    interventionId: string,
    response: string,
  ): Promise<ProactiveInterventionRecord | null> {
    const db = await this.getDb();
    const nowIso = new Date().toISOString();
    await db.runAsync(
      `UPDATE proactive_interventions
       SET status = 'responded', user_response = ?, updated_at = ?
       WHERE id = ?`,
      response.trim(),
      nowIso,
      interventionId,
    );
    const updated = await db.getFirstAsync<InterventionRow>(
      'SELECT * FROM proactive_interventions WHERE id = ?',
      interventionId,
    );
    return updated ? mapRow(updated) : null;
  }
}
