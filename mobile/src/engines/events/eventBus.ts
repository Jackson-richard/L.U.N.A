import { logger } from '@/core/logger';
import type { LunaDomainEvent, LunaEventType } from '@/core/types';
import { getLunaDatabase, type SqliteExecutor } from '@/database/sqliteClient';

interface DomainEventRow {
  id: string;
  type: LunaEventType;
  entity_id: string | null;
  dedupe_key: string;
  payload_json: string;
  created_at: string;
  processed_at: string | null;
}

export interface EmitEventInput<TPayload extends Record<string, unknown>> {
  type: LunaEventType;
  entityId?: string | null;
  dedupeKey: string;
  payload: TPayload;
  createdAt?: string;
}

export type DomainEventListener = (event: LunaDomainEvent) => void | Promise<void>;

function mapRowToEvent(row: DomainEventRow): LunaDomainEvent {
  let parsed: Record<string, unknown> = {};
  try {
    parsed = JSON.parse(row.payload_json) as Record<string, unknown>;
  } catch {
    parsed = {};
  }
  return {
    id: row.id,
    type: row.type,
    entityId: row.entity_id,
    dedupeKey: row.dedupe_key,
    payload: parsed,
    createdAt: row.created_at,
    processedAt: row.processed_at,
  };
}

export class PersistentDomainEventBus {
  private readonly listeners = new Set<DomainEventListener>();
  private readonly typeListeners = new Map<LunaEventType, Set<DomainEventListener>>();

  constructor(private readonly getDb: () => Promise<SqliteExecutor> = getLunaDatabase) {}

  subscribe(listener: DomainEventListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  subscribeType(type: LunaEventType, listener: DomainEventListener): () => void {
    const existing = this.typeListeners.get(type) ?? new Set<DomainEventListener>();
    existing.add(listener);
    this.typeListeners.set(type, existing);
    return () => {
      existing.delete(listener);
    };
  }

  async emit<TPayload extends Record<string, unknown>>(
    input: EmitEventInput<TPayload>,
  ): Promise<{ event: LunaDomainEvent; duplicate: boolean }> {
    const db = await this.getDb();
    const existing = await db.getFirstAsync<DomainEventRow>(
      'SELECT * FROM domain_events WHERE dedupe_key = ?',
      input.dedupeKey,
    );

    if (existing) {
      return { event: mapRowToEvent(existing), duplicate: true };
    }

    const id = `evt-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const createdAt = input.createdAt ?? new Date().toISOString();
    const payloadJson = JSON.stringify(input.payload);

    const result = await db.runAsync(
      `INSERT OR IGNORE INTO domain_events (id, type, entity_id, dedupe_key, payload_json, created_at, processed_at)
       VALUES (?, ?, ?, ?, ?, ?, NULL)`,
      id,
      input.type,
      input.entityId ?? null,
      input.dedupeKey,
      payloadJson,
      createdAt,
    );

    if (result.changes === 0) {
      const raced = await db.getFirstAsync<DomainEventRow>(
        'SELECT * FROM domain_events WHERE dedupe_key = ?',
        input.dedupeKey,
      );
      if (raced) {
        return { event: mapRowToEvent(raced), duplicate: true };
      }
    }

    const event: LunaDomainEvent = {
      id,
      type: input.type,
      entityId: input.entityId ?? null,
      dedupeKey: input.dedupeKey,
      payload: input.payload,
      createdAt,
      processedAt: null,
    };

    logger.debug('DomainEventBus', 'Emitted persistent domain event', {
      type: event.type,
      dedupeKey: event.dedupeKey,
    });

    await this.dispatchToListeners(event);
    return { event, duplicate: false };
  }

  private async dispatchToListeners(event: LunaDomainEvent): Promise<void> {
    const targets: DomainEventListener[] = [
      ...Array.from(this.listeners),
      ...Array.from(this.typeListeners.get(event.type) ?? []),
    ];

    for (const listener of targets) {
      try {
        await listener(event);
      } catch (err) {
        logger.warn('DomainEventBus', 'Listener threw on domain event', {
          type: event.type,
          message: err instanceof Error ? err.message : String(err),
        });
      }
    }
  }

  async listRecentEvents(limit: number = 30): Promise<LunaDomainEvent[]> {
    const db = await this.getDb();
    const rows = await db.getAllAsync<DomainEventRow>(
      'SELECT * FROM domain_events ORDER BY created_at DESC LIMIT ?',
      limit,
    );
    return rows.map(mapRowToEvent);
  }

  async listUnprocessedEvents(limit: number = 50): Promise<LunaDomainEvent[]> {
    const db = await this.getDb();
    const rows = await db.getAllAsync<DomainEventRow>(
      'SELECT * FROM domain_events WHERE processed_at IS NULL ORDER BY created_at ASC LIMIT ?',
      limit,
    );
    return rows.map(mapRowToEvent);
  }

  async markProcessed(eventId: string): Promise<void> {
    const db = await this.getDb();
    await db.runAsync(
      'UPDATE domain_events SET processed_at = ? WHERE id = ?',
      new Date().toISOString(),
      eventId,
    );
  }
}

export const domainEventBus = new PersistentDomainEventBus();
