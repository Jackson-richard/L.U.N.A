import { getLocalDateKey } from '@/core/dateTime';
import { getLunaDatabase, type SqliteExecutor } from '@/database/sqliteClient';

interface CooldownRow {
  cooldown_key: string;
  last_triggered_at: string;
  expires_at: string;
  trigger_count_today: number;
  date_key: string;
}

export class CooldownManager {
  constructor(private readonly getDb: () => Promise<SqliteExecutor> = getLunaDatabase) {}

  async isCoolingDown(cooldownKey: string, now: Date = new Date()): Promise<boolean> {
    const db = await this.getDb();
    const row = await db.getFirstAsync<CooldownRow>(
      'SELECT * FROM proactive_cooldowns WHERE cooldown_key = ?',
      cooldownKey,
    );
    if (!row) {
      return false;
    }
    const expiresMs = new Date(row.expires_at).getTime();
    return !Number.isNaN(expiresMs) && expiresMs > now.getTime();
  }

  async recordTrigger(
    cooldownKey: string,
    cooldownMinutes: number,
    now: Date = new Date(),
  ): Promise<void> {
    const db = await this.getDb();
    const dateKey = getLocalDateKey(now);
    const expiresAt = new Date(now.getTime() + Math.max(1, cooldownMinutes) * 60_000).toISOString();
    const existing = await db.getFirstAsync<CooldownRow>(
      'SELECT * FROM proactive_cooldowns WHERE cooldown_key = ?',
      cooldownKey,
    );

    const nextCount =
      existing && existing.date_key === dateKey ? existing.trigger_count_today + 1 : 1;

    await db.runAsync(
      `INSERT INTO proactive_cooldowns (cooldown_key, last_triggered_at, expires_at, trigger_count_today, date_key)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(cooldown_key) DO UPDATE SET
         last_triggered_at = excluded.last_triggered_at,
         expires_at = excluded.expires_at,
         trigger_count_today = excluded.trigger_count_today,
         date_key = excluded.date_key`,
      cooldownKey,
      now.toISOString(),
      expiresAt,
      nextCount,
      dateKey,
    );
  }

  async getTriggerCountToday(cooldownKey: string, now: Date = new Date()): Promise<number> {
    const db = await this.getDb();
    const dateKey = getLocalDateKey(now);
    const row = await db.getFirstAsync<CooldownRow>(
      'SELECT * FROM proactive_cooldowns WHERE cooldown_key = ?',
      cooldownKey,
    );
    if (!row || row.date_key !== dateKey) {
      return 0;
    }
    return row.trigger_count_today;
  }

  async getDailyDeliveredCount(now: Date = new Date()): Promise<number> {
    const db = await this.getDb();
    const dayPrefix = `${getLocalDateKey(now)}%`;
    const row = await db.getFirstAsync<{ count: number }>(
      `SELECT COUNT(*) AS count FROM proactive_interventions
       WHERE status IN ('delivered', 'responded') AND created_at LIKE ?`,
      dayPrefix,
    );
    return Number(row?.count ?? 0);
  }
}
