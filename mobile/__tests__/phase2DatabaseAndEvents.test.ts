import type { SQLiteBindValue } from 'expo-sqlite';

import { isWithinQuietHours, shiftPastQuietHours } from '@/core/dateTime';
import type { LunaEventType, NotificationPreferences } from '@/core/types';
import { runMigrations } from '@/database/migrations';
import type { SqliteExecutor } from '@/database/sqliteClient';
import { PersistentDomainEventBus } from '@/engines/events/eventBus';
import { PreferencesRepository } from '@/engines/preferences/preferencesRepository';

/**
 * Lightweight in-memory SQLite test double supporting migrations, tasks,
 * domain_events, and preferences tables for deterministic testing.
 */
class MigrationAndEventTestDriver implements SqliteExecutor {
  public executedSql: string[] = [];
  public taskColumns = new Set<string>([
    'id',
    'title',
    'notes',
    'priority',
    'status',
    'deadline',
    'created_at',
    'updated_at',
    'completed_at',
  ]);
  public migrations = new Map<number, { version: number; name: string; applied_at: string }>();
  public events = new Map<
    string,
    {
      id: string;
      type: LunaEventType;
      entity_id: string | null;
      dedupe_key: string;
      payload_json: string;
      created_at: string;
      processed_at: string | null;
    }
  >();
  public prefs = new Map<string, { key: string; value_json: string; updated_at: string }>();

  async execAsync(source: string): Promise<void> {
    this.executedSql.push(source);
    const alterMatch = /ALTER TABLE tasks ADD COLUMN (\w+)/i.exec(source);
    if (alterMatch) {
      this.taskColumns.add(alterMatch[1]);
    }
  }

  async runAsync(source: string, ...params: SQLiteBindValue[]): Promise<{ changes: number }> {
    if (source.startsWith('INSERT INTO schema_migrations')) {
      const [version, name, applied_at] = params as [number, string, string];
      this.migrations.set(version, { version, name, applied_at });
      return { changes: 1 };
    }

    if (source.startsWith('INSERT OR IGNORE INTO domain_events')) {
      const [id, type, entity_id, dedupe_key, payload_json, created_at] = params as [
        string,
        LunaEventType,
        string | null,
        string,
        string,
        string,
      ];
      if (this.events.has(dedupe_key)) {
        return { changes: 0 };
      }
      this.events.set(dedupe_key, {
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
      const [key, value_json, updated_at] = params as [string, string, string];
      this.prefs.set(key, { key, value_json, updated_at });
      return { changes: 1 };
    }

    return { changes: 0 };
  }

  async getAllAsync<T>(source: string): Promise<T[]> {
    if (source.startsWith('SELECT version FROM schema_migrations')) {
      return Array.from(this.migrations.values()).sort(
        (a, b) => a.version - b.version,
      ) as unknown as T[];
    }
    if (source.startsWith('PRAGMA table_info(tasks)')) {
      return Array.from(this.taskColumns).map((name) => ({ name })) as unknown as T[];
    }
    if (source.startsWith('SELECT * FROM domain_events')) {
      return Array.from(this.events.values()).sort((a, b) =>
        b.created_at.localeCompare(a.created_at),
      ) as unknown as T[];
    }
    return [];
  }

  async getFirstAsync<T>(source: string, ...params: SQLiteBindValue[]): Promise<T | null> {
    if (source.includes('FROM domain_events WHERE dedupe_key = ?')) {
      const [dedupeKey] = params as [string];
      return (this.events.get(dedupeKey) ?? null) as unknown as T | null;
    }
    if (source.includes('FROM preferences WHERE key = ?')) {
      const [key] = params as [string];
      return (this.prefs.get(key) ?? null) as unknown as T | null;
    }
    return null;
  }
}

describe('Phase 2 Migrations, Event Bus, Preferences, and Quiet Hours', () => {
  it('applies non-destructive v1 -> v6 migrations idempotently', async () => {
    const driver = new MigrationAndEventTestDriver();
    const firstRun = await runMigrations(driver);
    expect(firstRun).toEqual([1, 2, 3, 4, 5, 6]);
    expect(driver.taskColumns.has('category')).toBe(true);
    expect(driver.taskColumns.has('estimated_minutes')).toBe(true);
    expect(driver.taskColumns.has('recurrence_rule')).toBe(true);
    expect(driver.taskColumns.has('reminder_at')).toBe(true);

    const secondRun = await runMigrations(driver);
    expect(secondRun).toEqual([]);
  });

  it('persists and deduplicates all 9 typed domain events', async () => {
    const driver = new MigrationAndEventTestDriver();
    const bus = new PersistentDomainEventBus(async () => driver);
    const received: LunaEventType[] = [];
    bus.subscribe((evt) => {
      received.push(evt.type);
    });

    const eventTypes: LunaEventType[] = [
      'TASK_CREATED',
      'TASK_COMPLETED',
      'TASK_UPDATED',
      'TASK_OVERDUE',
      'DEADLINE_APPROACHING',
      'REMINDER_DUE',
      'TASK_SNOOZED',
      'DAILY_BRIEFING_DUE',
      'DAILY_REVIEW_DUE',
    ];

    for (const type of eventTypes) {
      const first = await bus.emit({
        type,
        entityId: 'task-1',
        dedupeKey: `${type}:task-1`,
        payload: { sample: true },
      });
      expect(first.duplicate).toBe(false);

      const second = await bus.emit({
        type,
        entityId: 'task-1',
        dedupeKey: `${type}:task-1`,
        payload: { sample: true },
      });
      expect(second.duplicate).toBe(true);
    }

    expect(received).toEqual(eventTypes);
    const stored = await bus.listRecentEvents(20);
    expect(stored).toHaveLength(9);
  });

  it('persists notification preferences and shifts schedules past overnight Quiet Hours', async () => {
    const driver = new MigrationAndEventTestDriver();
    const repo = new PreferencesRepository(async () => driver);

    const updated = await repo.updateNotificationPreferences({
      morningBriefingTime: '07:30',
      quietHoursEnabled: true,
      quietHoursStart: '22:00',
      quietHoursEnd: '07:00',
    });

    const loaded = await repo.getNotificationPreferences();
    expect(loaded.morningBriefingTime).toBe('07:30');
    expect(loaded.quietHoursEnabled).toBe(true);

    const lateNight = new Date('2026-12-05T23:15:00');
    expect(isWithinQuietHours(lateNight, updated)).toBe(true);
    const shifted = shiftPastQuietHours(lateNight, updated);
    expect(shifted.getDate()).toBe(6);
    expect(shifted.getHours()).toBe(7);
    expect(shifted.getMinutes()).toBe(0);

    const daytime = new Date('2026-12-05T14:00:00');
    const prefs: NotificationPreferences = updated;
    expect(isWithinQuietHours(daytime, prefs)).toBe(false);
    expect(shiftPastQuietHours(daytime, prefs).getTime()).toBe(daytime.getTime());
  });
});
