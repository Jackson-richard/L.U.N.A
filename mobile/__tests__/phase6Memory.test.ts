import type { SQLiteBindValue } from 'expo-sqlite';

import type {
  AuthSession,
  MemoryCategory,
  MemoryItem,
  MemoryPrivacyPreferences,
  MemoryStatus,
} from '@/core/types';
import type { SqliteExecutor } from '@/database/sqliteClient';
import { LunaAuthService } from '@/engines/auth/authService';
import { ClientToolBridge } from '@/engines/cognitive/toolBridge';
import type { MemoryCloudClient } from '@/engines/memory/memoryCloudClient';
import { Phase6MemoryEngine } from '@/engines/memory/memoryEngine';
import { MemoryLocalRepository } from '@/engines/memory/memoryLocalRepository';
import type { ITaskEngine } from '@/engines/task/taskEngine';

class InMemoryMemorySqlite implements SqliteExecutor {
  public rows = new Map<string, Record<string, unknown>>();
  public queue = new Map<string, Record<string, unknown>>();
  public tombstones = new Map<string, Record<string, unknown>>();
  public prefs = new Map<string, Record<string, unknown>>();

  async execAsync(): Promise<void> {}

  async runAsync(source: string, ...params: SQLiteBindValue[]): Promise<{ changes: number }> {
    if (source.startsWith('INSERT INTO memory_cache')) {
      const [
        id,
        user_id,
        category,
        title,
        content,
        summary,
        tags_json,
        importance,
        confidence,
        source_type,
        source_conversation_id,
        pinned,
        status,
        superseded_by,
        access_count,
        last_accessed_at,
        expires_at,
        content_hash,
        sync_state,
        created_at,
        updated_at,
      ] = params;
      this.rows.set(String(id), {
        id,
        user_id,
        category,
        title,
        content,
        summary,
        tags_json,
        importance,
        confidence,
        source_type,
        source_conversation_id,
        pinned,
        status,
        superseded_by,
        access_count,
        last_accessed_at,
        expires_at,
        content_hash,
        sync_state,
        created_at,
        updated_at,
      });
      return { changes: 1 };
    }

    if (source.startsWith('DELETE FROM memory_cache WHERE id = ? AND user_id = ?')) {
      const [id, userId] = params;
      const existing = this.rows.get(String(id));
      if (existing && existing.user_id === userId) {
        this.rows.delete(String(id));
        return { changes: 1 };
      }
      return { changes: 0 };
    }

    if (source.startsWith("DELETE FROM memory_cache WHERE user_id = ? AND sync_state = 'synced'")) {
      const [userId] = params;
      let changes = 0;
      for (const [k, v] of this.rows.entries()) {
        if (v.user_id === userId && v.sync_state === 'synced') {
          this.rows.delete(k);
          changes += 1;
        }
      }
      return { changes };
    }

    if (source.startsWith('DELETE FROM memory_cache WHERE user_id = ?')) {
      const [userId] = params;
      let changes = 0;
      for (const [k, v] of this.rows.entries()) {
        if (v.user_id === userId) {
          this.rows.delete(k);
          changes += 1;
        }
      }
      return { changes };
    }

    if (source.startsWith('INSERT INTO memory_sync_queue')) {
      const [id, user_id, operation, memory_id, payload_json, created_at, updated_at] = params;
      this.queue.set(String(id), {
        id,
        user_id,
        operation,
        memory_id,
        payload_json,
        attempts: 0,
        last_error: null,
        created_at,
        updated_at,
      });
      return { changes: 1 };
    }

    if (source.startsWith('DELETE FROM memory_sync_queue WHERE user_id = ? AND memory_id = ?')) {
      const [userId, memoryId] = params;
      for (const [k, v] of this.queue.entries()) {
        if (v.user_id === userId && v.memory_id === memoryId) {
          this.queue.delete(k);
        }
      }
      return { changes: 1 };
    }

    if (source.startsWith('DELETE FROM memory_sync_queue WHERE user_id = ?')) {
      const [userId] = params;
      for (const [k, v] of this.queue.entries()) {
        if (v.user_id === userId) {
          this.queue.delete(k);
        }
      }
      return { changes: 1 };
    }

    if (source.startsWith('INSERT OR REPLACE INTO memory_tombstones')) {
      const [memory_id, user_id, reason, deleted_at] = params;
      this.tombstones.set(String(memory_id), { memory_id, user_id, reason, deleted_at });
      return { changes: 1 };
    }

    if (source.startsWith('DELETE FROM memory_tombstones WHERE user_id = ?')) {
      const [userId] = params;
      for (const [k, v] of this.tombstones.entries()) {
        if (v.user_id === userId) {
          this.tombstones.delete(k);
        }
      }
      return { changes: 1 };
    }

    if (source.startsWith('INSERT INTO memory_privacy_prefs')) {
      const [
        user_id,
        memory_enabled,
        auto_extract_enabled,
        explicit_only_mode,
        require_sensitive_confirmation,
        cloud_sync_enabled,
        retention_days,
        excluded_categories_json,
        last_synced_at,
        updated_at,
      ] = params;
      const existing = this.prefs.get(String(user_id));
      this.prefs.set(String(user_id), {
        user_id,
        memory_enabled,
        auto_extract_enabled,
        explicit_only_mode,
        require_sensitive_confirmation,
        cloud_sync_enabled,
        retention_days,
        excluded_categories_json,
        last_synced_at: last_synced_at ?? existing?.last_synced_at ?? null,
        updated_at,
      });
      return { changes: 1 };
    }

    return { changes: 0 };
  }

  async getAllAsync<T>(source: string, ...params: SQLiteBindValue[]): Promise<T[]> {
    if (source.includes('FROM memory_cache')) {
      const userId = params[0];
      const matches = Array.from(this.rows.values()).filter((r) => {
        if (r.user_id !== userId) return false;
        if (source.includes("status != 'deleted'") && r.status === 'deleted') return false;
        if (source.includes('status = ?') && r.status !== params[1]) return false;
        return true;
      });
      return matches as unknown as T[];
    }
    if (source.includes('FROM memory_sync_queue')) {
      const userId = params[0];
      return Array.from(this.queue.values()).filter((r) => r.user_id === userId) as unknown as T[];
    }
    return [];
  }

  async getFirstAsync<T>(source: string, ...params: SQLiteBindValue[]): Promise<T | null> {
    if (source.includes('FROM memory_cache WHERE id = ? AND user_id = ?')) {
      const [id, userId] = params;
      const row = this.rows.get(String(id));
      return (row && row.user_id === userId ? row : null) as unknown as T | null;
    }
    if (source.includes('FROM memory_privacy_prefs WHERE user_id = ?')) {
      const [userId] = params;
      return (this.prefs.get(String(userId)) ?? null) as unknown as T | null;
    }
    return null;
  }
}

describe('Phase 6 Memory Engine, Auth, Offline Queue & Tool Bridge', () => {
  it('blocks credentials client-side and enforces per-user SQLite isolation', async () => {
    const db = new InMemoryMemorySqlite();
    const localRepo = new MemoryLocalRepository(async () => db);

    let currentSession: AuthSession | null = {
      userId: 'user-a',
      email: 'a@luna.test',
      accessToken: 'token-a',
      refreshToken: 'refresh-a',
      expiresAtEpochMs: Date.now() + 3600_000,
    };

    const fakeAuth = {
      getSession: jest.fn(async () => currentSession),
    } as unknown as LunaAuthService;

    const fakeCloud = {
      createMemory: jest.fn(async () => {
        throw new Error('offline');
      }),
      searchMemories: jest.fn(async () => {
        throw new Error('offline');
      }),
      syncBatch: jest.fn(async (_token: string, payload: { upserts: MemoryItem[] }) => ({
        syncedAt: '2026-12-06T10:00:00.000Z',
        memories: payload.upserts.map((u) => ({
          ...u,
          id: 'cloud-uuid-1',
          syncState: 'synced' as const,
        })),
        tombstoneIds: [],
        preferences: {
          memoryEnabled: true,
          autoExtractEnabled: true,
          explicitOnlyMode: false,
          requireSensitiveConfirmation: true,
          cloudSyncEnabled: true,
          retentionDays: null,
          excludedCategories: [] as MemoryCategory[],
        },
      })),
    } as unknown as MemoryCloudClient;

    const engine = new Phase6MemoryEngine(fakeAuth, localRepo, fakeCloud);

    // 1. Secret credential rejected before touching SQLite or cloud
    await expect(
      engine.remember({ content: 'My password is SecretPassword999!' }),
    ).rejects.toThrow(/passwords/i);

    // 2. Offline store queues sync item safely
    const saved = await engine.remember({
      content: 'Prefer morning study blocks at 7 AM.',
      category: 'PREFERENCE',
      pinned: true,
    });
    expect(saved.synced).toBe(false);
    expect(saved.action).toBe('queued_offline');
    expect(await engine.getPendingSyncCount()).toBe(1);

    // 3. Offline lexical search finds cached record for User A
    const offlineSearch = await engine.search('morning study');
    expect(offlineSearch.usedVectorSearch).toBe(false);
    expect(offlineSearch.results).toHaveLength(1);
    expect(offlineSearch.results[0].memory.pinned).toBe(true);

    // 4. Switch to User B -> strict isolation returns ZERO items from User A
    currentSession = {
      userId: 'user-b',
      email: 'b@luna.test',
      accessToken: 'token-b',
      refreshToken: 'refresh-b',
      expiresAtEpochMs: Date.now() + 3600_000,
    };
    const userBItems = await engine.listMemories({ status: 'active' as MemoryStatus });
    expect(userBItems).toHaveLength(0);

    // 5. Switch back to User A -> sync reconciles pending queue with Supabase server snapshot
    currentSession = {
      userId: 'user-a',
      email: 'a@luna.test',
      accessToken: 'token-a',
      refreshToken: 'refresh-a',
      expiresAtEpochMs: Date.now() + 3600_000,
    };
    const syncRes = await engine.syncNow();
    expect(syncRes.syncedFromCloud).toBe(true);
    expect(syncRes.pendingCount).toBe(0);
    const syncedList = await engine.listMemories();
    expect(syncedList.some((m) => m.id === 'cloud-uuid-1' && m.syncState === 'synced')).toBe(true);
  });

  it('routes all 6 Memory Engine tools cleanly through ClientToolBridge', async () => {
    const db = new InMemoryMemorySqlite();
    const localRepo = new MemoryLocalRepository(async () => db);
    const fakeAuth = {
      getSession: jest.fn(async () => null),
    } as unknown as LunaAuthService;
    const engine = new Phase6MemoryEngine(fakeAuth, localRepo, {} as MemoryCloudClient);

    const bridge = new ClientToolBridge({} as ITaskEngine, engine);

    const rem = await bridge.executeToolCall({
      action_id: 'act-mem-1',
      tool_name: 'remember_information',
      arguments: {
        content: 'Always speak calmly during morning briefings.',
        category: 'INSTRUCTION',
        pinned: true,
      },
      requires_confirmation: false,
    });
    expect(rem.success).toBe(true);

    const listRes = await bridge.executeToolCall({
      action_id: 'act-mem-2',
      tool_name: 'list_memories',
      arguments: { category: 'INSTRUCTION' },
      requires_confirmation: false,
    });
    expect(listRes.success).toBe(true);
    expect((listRes.data as { count: number }).count).toBe(1);

    const recallRes = await bridge.executeToolCall({
      action_id: 'act-mem-3',
      tool_name: 'recall_memory',
      arguments: { query: 'morning briefings' },
      requires_confirmation: false,
    });
    expect(recallRes.success).toBe(true);

    // Unconfirmed forget_memory must fail safely
    const blockedForget = await bridge.executeToolCall(
      {
        action_id: 'act-mem-4',
        tool_name: 'forget_memory',
        arguments: { target_query: 'morning briefings' },
        requires_confirmation: true,
      },
      false,
    );
    expect(blockedForget.success).toBe(false);

    // Confirmed forget_memory succeeds and removes cached item
    const okForget = await bridge.executeToolCall(
      {
        action_id: 'act-mem-5',
        tool_name: 'forget_memory',
        arguments: { target_query: 'morning briefings' },
        requires_confirmation: true,
      },
      true,
    );
    expect(okForget.success).toBe(true);
    expect(await engine.listMemories()).toHaveLength(0);
  });

  it('persists AuthSession securely across instances via expo-secure-store and validates privacy toggles', async () => {
    const authConfig = {
      supabaseUrl: 'https://example.supabase.co',
      supabasePublishableKey: 'sb_publishable_test',
    };
    const auth = new LunaAuthService(authConfig);
    const originalFetch = globalThis.fetch;
    globalThis.fetch = jest.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        access_token: 'jwt-live-mock',
        refresh_token: 'ref-live-mock',
        expires_in: 3600,
        user: { id: 'uuid-user-1', email: 'explorer@luna.test' },
      }),
    })) as unknown as typeof fetch;

    try {
      const signedIn = await auth.signInWithPassword('explorer@luna.test', 'StrongPass123!');
      expect(signedIn.userId).toBe('uuid-user-1');

      const authRestarted = new LunaAuthService(authConfig);
      const restored = await authRestarted.getSession();
      expect(restored?.email).toBe('explorer@luna.test');
      expect(restored?.accessToken).toBe('jwt-live-mock');

      await authRestarted.signOut();
      expect(await authRestarted.getSession()).toBeNull();
    } finally {
      globalThis.fetch = originalFetch;
    }

    const db = new InMemoryMemorySqlite();
    const repo = new MemoryLocalRepository(async () => db);
    const engine = new Phase6MemoryEngine(
      { getSession: jest.fn(async () => null) } as unknown as LunaAuthService,
      repo,
      {} as MemoryCloudClient,
    );
    const prefs: MemoryPrivacyPreferences = await engine.updatePrivacyPreferences({
      memoryEnabled: false,
      retentionDays: 90,
    });
    expect(prefs.memoryEnabled).toBe(false);
    expect(prefs.retentionDays).toBe(90);
    await expect(engine.remember({ content: 'Anything while disabled' })).rejects.toThrow(/turned off/i);
  });
});
