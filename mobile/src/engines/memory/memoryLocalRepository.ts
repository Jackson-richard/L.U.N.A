import { getLunaDatabase, type SqliteExecutor } from '@/database/sqliteClient';
import type {
  MemoryCategory,
  MemoryItem,
  MemoryPrivacyPreferences,
  MemorySourceType,
  MemoryStatus,
  MemorySyncState,
  ScoredMemoryItem,
} from '@/core/types';
import { DEFAULT_MEMORY_PRIVACY_PREFERENCES } from './privacyClient';

interface MemoryCacheRow {
  id: string;
  user_id: string;
  category: MemoryCategory;
  title: string;
  content: string;
  summary: string | null;
  tags_json: string;
  importance: number;
  confidence: number;
  source_type: MemorySourceType;
  source_conversation_id: string | null;
  pinned: number;
  status: MemoryStatus;
  superseded_by: string | null;
  access_count: number;
  last_accessed_at: string | null;
  expires_at: string | null;
  content_hash: string;
  sync_state: MemorySyncState;
  created_at: string;
  updated_at: string;
}

interface SyncQueueRow {
  id: string;
  user_id: string;
  operation: 'upsert' | 'delete';
  memory_id: string;
  payload_json: string;
  attempts: number;
  last_error: string | null;
  created_at: string;
  updated_at: string;
}

interface PrivacyPrefsRow {
  user_id: string;
  memory_enabled: number;
  auto_extract_enabled: number;
  explicit_only_mode: number;
  require_sensitive_confirmation: number;
  cloud_sync_enabled: number;
  retention_days: number | null;
  excluded_categories_json: string;
  last_synced_at: string | null;
  updated_at: string;
}

function rowToItem(row: MemoryCacheRow): MemoryItem {
  let tags: string[] = [];
  try {
    const parsed = JSON.parse(row.tags_json);
    if (Array.isArray(parsed)) {
      tags = parsed.filter((t): t is string => typeof t === 'string');
    }
  } catch {
    tags = [];
  }
  return {
    id: row.id,
    userId: row.user_id,
    category: row.category,
    title: row.title,
    content: row.content,
    summary: row.summary,
    tags,
    importance: row.importance,
    confidence: row.confidence,
    sourceType: row.source_type,
    sourceConversationId: row.source_conversation_id,
    pinned: Boolean(row.pinned),
    status: row.status,
    supersededBy: row.superseded_by,
    accessCount: row.access_count,
    lastAccessedAt: row.last_accessed_at,
    expiresAt: row.expires_at,
    contentHash: row.content_hash,
    syncState: row.sync_state,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export class MemoryLocalRepository {
  constructor(private readonly dbProvider: () => Promise<SqliteExecutor> = getLunaDatabase) {}

  async listCached(
    userId: string,
    options?: {
      category?: MemoryCategory | null;
      status?: MemoryStatus | null;
      pinnedOnly?: boolean;
      searchQuery?: string;
    },
  ): Promise<MemoryItem[]> {
    const db = await this.dbProvider();
    const clauses: string[] = ['user_id = ?'];
    const params: (string | number | null)[] = [userId];

    if (options?.status) {
      clauses.push('status = ?');
      params.push(options.status);
    } else {
      clauses.push("status != 'deleted'");
    }
    if (options?.category) {
      clauses.push('category = ?');
      params.push(options.category);
    }
    if (options?.pinnedOnly) {
      clauses.push('pinned = 1');
    }

    const rows = await db.getAllAsync<MemoryCacheRow>(
      `SELECT * FROM memory_cache WHERE ${clauses.join(' AND ')} ORDER BY pinned DESC, updated_at DESC`,
      ...params,
    );
    let items = rows.map(rowToItem);
    const q = options?.searchQuery?.trim().toLowerCase();
    if (q) {
      items = items.filter(
        (m) =>
          m.title.toLowerCase().includes(q) ||
          m.content.toLowerCase().includes(q) ||
          m.tags.some((t) => t.toLowerCase().includes(q)),
      );
    }
    return items;
  }

  async getById(userId: string, memoryId: string): Promise<MemoryItem | null> {
    const db = await this.dbProvider();
    const row = await db.getFirstAsync<MemoryCacheRow>(
      'SELECT * FROM memory_cache WHERE id = ? AND user_id = ?',
      memoryId,
      userId,
    );
    return row ? rowToItem(row) : null;
  }

  async upsertCache(item: MemoryItem): Promise<MemoryItem> {
    const db = await this.dbProvider();
    await db.runAsync(
      `INSERT INTO memory_cache (
        id, user_id, category, title, content, summary, tags_json,
        importance, confidence, source_type, source_conversation_id,
        pinned, status, superseded_by, access_count, last_accessed_at,
        expires_at, content_hash, sync_state, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        category = excluded.category,
        title = excluded.title,
        content = excluded.content,
        summary = excluded.summary,
        tags_json = excluded.tags_json,
        importance = excluded.importance,
        confidence = excluded.confidence,
        source_type = excluded.source_type,
        source_conversation_id = excluded.source_conversation_id,
        pinned = excluded.pinned,
        status = excluded.status,
        superseded_by = excluded.superseded_by,
        access_count = excluded.access_count,
        last_accessed_at = excluded.last_accessed_at,
        expires_at = excluded.expires_at,
        content_hash = excluded.content_hash,
        sync_state = excluded.sync_state,
        updated_at = excluded.updated_at`,
      item.id,
      item.userId,
      item.category,
      item.title,
      item.content,
      item.summary,
      JSON.stringify(item.tags),
      item.importance,
      item.confidence,
      item.sourceType,
      item.sourceConversationId,
      item.pinned ? 1 : 0,
      item.status,
      item.supersededBy,
      item.accessCount,
      item.lastAccessedAt,
      item.expiresAt,
      item.contentHash,
      item.syncState,
      item.createdAt,
      item.updatedAt,
    );
    return item;
  }

  async removeFromCache(userId: string, memoryId: string): Promise<void> {
    const db = await this.dbProvider();
    await db.runAsync('DELETE FROM memory_cache WHERE id = ? AND user_id = ?', memoryId, userId);
  }

  async recordTombstone(userId: string, memoryId: string, reason: string = 'user_deleted'): Promise<void> {
    const db = await this.dbProvider();
    await db.runAsync(
      `INSERT OR REPLACE INTO memory_tombstones (memory_id, user_id, reason, deleted_at)
       VALUES (?, ?, ?, ?)`,
      memoryId,
      userId,
      reason,
      new Date().toISOString(),
    );
  }

  async enqueueSync(
    userId: string,
    operation: 'upsert' | 'delete',
    memoryId: string,
    payload: Record<string, unknown>,
  ): Promise<void> {
    const db = await this.dbProvider();
    const now = new Date().toISOString();
    await db.runAsync(
      'DELETE FROM memory_sync_queue WHERE user_id = ? AND memory_id = ?',
      userId,
      memoryId,
    );
    await db.runAsync(
      `INSERT INTO memory_sync_queue (id, user_id, operation, memory_id, payload_json, attempts, last_error, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 0, NULL, ?, ?)`,
      `syncq-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      userId,
      operation,
      memoryId,
      JSON.stringify(payload),
      now,
      now,
    );
  }

  async listSyncQueue(userId: string): Promise<SyncQueueRow[]> {
    const db = await this.dbProvider();
    return db.getAllAsync<SyncQueueRow>(
      'SELECT * FROM memory_sync_queue WHERE user_id = ? ORDER BY created_at ASC',
      userId,
    );
  }

  async clearSyncQueue(userId: string, syncedMemoryIds?: string[]): Promise<void> {
    const db = await this.dbProvider();
    if (!syncedMemoryIds || syncedMemoryIds.length === 0) {
      await db.runAsync('DELETE FROM memory_sync_queue WHERE user_id = ?', userId);
      return;
    }
    for (const id of syncedMemoryIds) {
      await db.runAsync(
        'DELETE FROM memory_sync_queue WHERE user_id = ? AND memory_id = ?',
        userId,
        id,
      );
    }
  }

  async replaceWithServerSnapshot(
    userId: string,
    serverItems: MemoryItem[],
    tombstoneIds: string[],
  ): Promise<void> {
    const db = await this.dbProvider();
    const tombstoneSet = new Set(tombstoneIds);
    const localPending = await this.listCached(userId, { status: null });
    const pendingUpsertIds = new Set(
      localPending.filter((m) => m.syncState === 'pending_upsert').map((m) => m.id),
    );

    // Delete already-synced rows for this user and apply clean server state
    await db.runAsync(
      "DELETE FROM memory_cache WHERE user_id = ? AND sync_state = 'synced'",
      userId,
    );

    for (const tid of tombstoneIds) {
      await this.recordTombstone(userId, tid, 'cloud_tombstone');
      await db.runAsync('DELETE FROM memory_cache WHERE id = ? AND user_id = ?', tid, userId);
    }

    for (const item of serverItems) {
      if (tombstoneSet.has(item.id) || pendingUpsertIds.has(item.id)) {
        continue;
      }
      await this.upsertCache({ ...item, userId, syncState: 'synced' });
    }
  }

  async clearAllForUser(userId: string): Promise<void> {
    const db = await this.dbProvider();
    await db.runAsync('DELETE FROM memory_cache WHERE user_id = ?', userId);
    await db.runAsync('DELETE FROM memory_sync_queue WHERE user_id = ?', userId);
    await db.runAsync('DELETE FROM memory_tombstones WHERE user_id = ?', userId);
  }

  async searchOfflineLexical(
    userId: string,
    query: string,
    categories?: MemoryCategory[],
    limit: number = 8,
  ): Promise<ScoredMemoryItem[]> {
    const all = await this.listCached(userId, { status: 'active' });
    const filtered = categories?.length
      ? all.filter((m) => categories.includes(m.category))
      : all;
    const tokens = query
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((t) => t.length >= 2);

    const scored: ScoredMemoryItem[] = [];
    for (const mem of filtered) {
      const hay = `${mem.title} ${mem.content} ${mem.tags.join(' ')}`.toLowerCase();
      let matches = 0;
      for (const tok of tokens) {
        if (hay.includes(tok)) {
          matches += 1;
        }
      }
      const sim = tokens.length === 0 ? (mem.pinned ? 0.8 : 0.4) : matches / tokens.length;
      if (sim > 0 || mem.pinned) {
        const boost = (mem.pinned ? 0.25 : 0) + (mem.category === 'INSTRUCTION' ? 0.15 : 0);
        scored.push({
          memory: mem,
          similarity: Math.min(1, sim),
          relevanceScore: Math.min(1.5, sim * 0.6 + mem.importance * 0.25 + boost),
        });
      }
    }
    scored.sort((a, b) => b.relevanceScore - a.relevanceScore);
    return scored.slice(0, limit);
  }

  async getPrivacyPreferences(
    userId: string,
  ): Promise<{ prefs: MemoryPrivacyPreferences; lastSyncedAt: string | null }> {
    const db = await this.dbProvider();
    const row = await db.getFirstAsync<PrivacyPrefsRow>(
      'SELECT * FROM memory_privacy_prefs WHERE user_id = ?',
      userId,
    );
    if (!row) {
      return { prefs: { ...DEFAULT_MEMORY_PRIVACY_PREFERENCES }, lastSyncedAt: null };
    }
    let excluded: MemoryCategory[] = [];
    try {
      const parsed = JSON.parse(row.excluded_categories_json);
      if (Array.isArray(parsed)) {
        excluded = parsed as MemoryCategory[];
      }
    } catch {
      excluded = [];
    }
    return {
      prefs: {
        memoryEnabled: Boolean(row.memory_enabled),
        autoExtractEnabled: Boolean(row.auto_extract_enabled),
        explicitOnlyMode: Boolean(row.explicit_only_mode),
        requireSensitiveConfirmation: Boolean(row.require_sensitive_confirmation),
        cloudSyncEnabled: Boolean(row.cloud_sync_enabled),
        retentionDays: row.retention_days,
        excludedCategories: excluded,
      },
      lastSyncedAt: row.last_synced_at,
    };
  }

  async savePrivacyPreferences(
    userId: string,
    prefs: MemoryPrivacyPreferences,
    lastSyncedAt?: string | null,
  ): Promise<MemoryPrivacyPreferences> {
    const db = await this.dbProvider();
    const existing = await this.getPrivacyPreferences(userId);
    const nextSynced = lastSyncedAt === undefined ? existing.lastSyncedAt : lastSyncedAt;
    await db.runAsync(
      `INSERT INTO memory_privacy_prefs (
        user_id, memory_enabled, auto_extract_enabled, explicit_only_mode,
        require_sensitive_confirmation, cloud_sync_enabled, retention_days,
        excluded_categories_json, last_synced_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(user_id) DO UPDATE SET
        memory_enabled = excluded.memory_enabled,
        auto_extract_enabled = excluded.auto_extract_enabled,
        explicit_only_mode = excluded.explicit_only_mode,
        require_sensitive_confirmation = excluded.require_sensitive_confirmation,
        cloud_sync_enabled = excluded.cloud_sync_enabled,
        retention_days = excluded.retention_days,
        excluded_categories_json = excluded.excluded_categories_json,
        last_synced_at = COALESCE(excluded.last_synced_at, memory_privacy_prefs.last_synced_at),
        updated_at = excluded.updated_at`,
      userId,
      prefs.memoryEnabled ? 1 : 0,
      prefs.autoExtractEnabled ? 1 : 0,
      prefs.explicitOnlyMode ? 1 : 0,
      prefs.requireSensitiveConfirmation ? 1 : 0,
      prefs.cloudSyncEnabled ? 1 : 0,
      prefs.retentionDays,
      JSON.stringify(prefs.excludedCategories),
      nextSynced,
      new Date().toISOString(),
    );
    return prefs;
  }

  async updateLastSyncedAt(userId: string, syncedAt: string): Promise<void> {
    const current = await this.getPrivacyPreferences(userId);
    await this.savePrivacyPreferences(userId, current.prefs, syncedAt);
  }
}

export const memoryLocalRepository = new MemoryLocalRepository();
