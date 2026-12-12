import type { SQLiteBindValue } from 'expo-sqlite';

import type { TaskItem } from '@/core/types';
import { runMigrations } from '@/database/migrations';
import type { SqliteExecutor } from '@/database/sqliteClient';
import { Phase3CognitiveEngine } from '@/engines/cognitive/cognitiveEngine';
import { buildContextSnapshot } from '@/engines/cognitive/contextSnapshot';
import { ConversationRepository } from '@/engines/cognitive/conversationRepository';
import { ClientToolBridge } from '@/engines/cognitive/toolBridge';
import {
  DEFAULT_NOTIFICATION_PREFERENCES,
  type PreferencesRepository,
} from '@/engines/preferences/preferencesRepository';
import type { ITaskEngine } from '@/engines/task/taskEngine';

class ConversationSqliteTestDriver implements SqliteExecutor {
  public tables = new Set<string>();
  public migrations = new Map<number, { version: number; name: string; applied_at: string }>();
  public conversations = new Map<
    string,
    {
      id: string;
      title: string;
      summary: string | null;
      retention_days: number;
      created_at: string;
      updated_at: string;
    }
  >();
  public messages: {
    id: string;
    conversation_id: string;
    role: 'user' | 'assistant';
    text: string;
    model: string | null;
    tool_summary: string | null;
    created_at: string;
  }[] = [];

  async execAsync(source: string): Promise<void> {
    if (source.includes('CREATE TABLE IF NOT EXISTS conversations')) {
      this.tables.add('conversations');
    }
    if (source.includes('CREATE TABLE IF NOT EXISTS conversation_messages')) {
      this.tables.add('conversation_messages');
    }
  }

  async runAsync(source: string, ...params: SQLiteBindValue[]): Promise<{ changes: number }> {
    if (source.startsWith('INSERT INTO schema_migrations')) {
      const [version, name, applied_at] = params as [number, string, string];
      this.migrations.set(version, { version, name, applied_at });
      return { changes: 1 };
    }
    if (source.startsWith('INSERT INTO conversations')) {
      const [id, title, retention_days, created_at, updated_at] = params as [
        string,
        string,
        number,
        string,
        string,
      ];
      this.conversations.set(id, {
        id,
        title,
        summary: null,
        retention_days,
        created_at,
        updated_at,
      });
      return { changes: 1 };
    }
    if (source.startsWith('INSERT INTO conversation_messages')) {
      const [id, conversation_id, role, text, model, tool_summary, created_at] = params as [
        string,
        string,
        'user' | 'assistant',
        string,
        string | null,
        string | null,
        string,
      ];
      this.messages.push({
        id,
        conversation_id,
        role,
        text,
        model,
        tool_summary,
        created_at,
      });
      return { changes: 1 };
    }
    if (source.startsWith('UPDATE conversations SET updated_at = ? WHERE id = ?')) {
      const [updated_at, id] = params as [string, string];
      const conv = this.conversations.get(id);
      if (conv) conv.updated_at = updated_at;
      return { changes: conv ? 1 : 0 };
    }
    if (source.startsWith('UPDATE conversations SET summary = ?, updated_at = ? WHERE id = ?')) {
      const [summary, updated_at, id] = params as [string, string, string];
      const conv = this.conversations.get(id);
      if (conv) {
        conv.summary = summary;
        conv.updated_at = updated_at;
      }
      return { changes: conv ? 1 : 0 };
    }
    if (source.startsWith('UPDATE conversations SET retention_days = ?')) {
      const [retention_days, updated_at, id] = params as [number, string, string];
      const conv = this.conversations.get(id);
      if (conv) {
        conv.retention_days = retention_days;
        conv.updated_at = updated_at;
      }
      return { changes: conv ? 1 : 0 };
    }
    if (source.startsWith('DELETE FROM conversation_messages WHERE conversation_id = ? AND created_at < ?')) {
      const [convId, cutoff] = params as [string, string];
      const before = this.messages.length;
      this.messages = this.messages.filter(
        (m) => !(m.conversation_id === convId && m.created_at < cutoff),
      );
      return { changes: before - this.messages.length };
    }
    if (source.startsWith('DELETE FROM conversation_messages WHERE conversation_id = ?')) {
      const [convId] = params as [string];
      const before = this.messages.length;
      this.messages = this.messages.filter((m) => m.conversation_id !== convId);
      return { changes: before - this.messages.length };
    }
    if (source.startsWith('UPDATE conversations SET summary = NULL')) {
      const [updated_at, id] = params as [string, string];
      const conv = this.conversations.get(id);
      if (conv) {
        conv.summary = null;
        conv.updated_at = updated_at;
      }
      return { changes: conv ? 1 : 0 };
    }
    return { changes: 0 };
  }

  async getAllAsync<T>(source: string, ...params: SQLiteBindValue[]): Promise<T[]> {
    if (source.startsWith('SELECT version FROM schema_migrations')) {
      return Array.from(this.migrations.values()) as unknown as T[];
    }
    if (source.startsWith('PRAGMA table_info(tasks)')) {
      return ['id', 'title', 'priority', 'status'].map((name) => ({ name })) as unknown as T[];
    }
    if (source.startsWith('SELECT * FROM conversation_messages WHERE conversation_id = ?')) {
      const [convId] = params as [string];
      return this.messages
        .filter((m) => m.conversation_id === convId)
        .sort((a, b) => a.created_at.localeCompare(b.created_at)) as unknown as T[];
    }
    return [];
  }

  async getFirstAsync<T>(source: string, ...params: SQLiteBindValue[]): Promise<T | null> {
    if (source.startsWith('SELECT * FROM conversations ORDER BY updated_at DESC')) {
      const first = Array.from(this.conversations.values())[0] ?? null;
      return first as unknown as T | null;
    }
    if (source.startsWith('SELECT * FROM conversations WHERE id = ?')) {
      const [id] = params as [string];
      return (this.conversations.get(id) ?? null) as unknown as T | null;
    }
    return null;
  }
}

function makeFakeTaskEngine(): { engine: ITaskEngine; store: TaskItem[] } {
  const store: TaskItem[] = [];
  const engine: ITaskEngine = {
    id: 'task',
    name: 'Task Engine',
    readiness: 'active_local',
    summary: 'Test fake TaskEngine',
    listTasks: jest.fn(async (filter = 'all') => {
      if (filter === 'all') return [...store];
      if (filter === 'overdue') {
        return store.filter(
          (t) => t.status === 'pending' && t.deadline && new Date(t.deadline) < new Date(),
        );
      }
      return store.filter((t) => t.status === filter);
    }),
    getTaskById: jest.fn(async (id) => store.find((t) => t.id === id) ?? null),
    createTask: jest.fn(async (input) => {
      if (!input.title.trim()) throw new Error('Task title cannot be empty.');
      const now = new Date().toISOString();
      const item: TaskItem = {
        id: `task-${store.length + 1}`,
        title: input.title.trim(),
        notes: input.notes ?? null,
        category: input.category ?? 'general',
        priority: input.priority,
        status: 'pending',
        deadline: input.deadline ?? null,
        estimatedMinutes: input.estimatedMinutes ?? null,
        recurrenceRule: input.recurrenceRule ?? 'none',
        recurrenceInterval: input.recurrenceInterval ?? 1,
        reminderAt: input.reminderAt ?? null,
        snoozedUntil: null,
        reminderNotificationId: null,
        subtasks: [],
        createdAt: now,
        updatedAt: now,
        completedAt: null,
      };
      store.push(item);
      return item;
    }),
    updateTask: jest.fn(async (id, patch) => {
      const item = store.find((t) => t.id === id);
      if (!item) return null;
      Object.assign(item, patch);
      return item;
    }),
    toggleTaskCompletion: jest.fn(async (id) => {
      const item = store.find((t) => t.id === id);
      if (!item) return null;
      item.status = item.status === 'pending' ? 'completed' : 'pending';
      item.completedAt = item.status === 'completed' ? new Date().toISOString() : null;
      return item;
    }),
    reopenTask: jest.fn(async (id) => {
      const item = store.find((t) => t.id === id);
      if (!item) return null;
      item.status = 'pending';
      item.completedAt = null;
      return item;
    }),
    rescheduleTask: jest.fn(async (id, newDeadline, newReminderAt) => {
      const item = store.find((t) => t.id === id);
      if (!item) return null;
      item.deadline = newDeadline;
      if (newReminderAt !== undefined) item.reminderAt = newReminderAt;
      return item;
    }),
    deleteTask: jest.fn(async (id) => {
      const idx = store.findIndex((t) => t.id === id);
      if (idx === -1) return false;
      store.splice(idx, 1);
      return true;
    }),
    addSubtask: jest.fn(),
    toggleSubtask: jest.fn(),
    deleteSubtask: jest.fn(),
    snoozeTaskReminder: jest.fn(async (id, minutes) => {
      const item = store.find((t) => t.id === id);
      if (!item) return null;
      item.snoozedUntil = new Date(Date.now() + minutes * 60_000).toISOString();
      return item;
    }),
    cancelTaskReminder: jest.fn(),
    syncDeadlineAndReminderStates: jest.fn(async () => undefined),
    resyncPendingTaskReminders: jest.fn(async () => undefined),
    getPrioritizedTasks: jest.fn(async () =>
      store
        .filter((t) => t.status === 'pending')
        .map((task) => ({
          task,
          score: 80,
          reason: 'High priority',
          isOverdue: false,
          isApproaching: false,
        })),
    ),
    getAnalyticsSummary: jest.fn(async () => ({
      daily: {
        completedToday: store.filter((t) => t.status === 'completed').length,
        pendingTotal: store.filter((t) => t.status === 'pending').length,
        overdueCount: 0,
        dueTodayCount: 0,
        completionRate: 50,
        plannedMinutesToday: 30,
        completedMinutesToday: 15,
      },
      weekly: {
        totalCompleted7d: 1,
        dailyBreakdown: [],
        categoryBreakdown: [],
        streakDays: 1,
      },
    })),
    getProgressSummary: jest.fn(async () => ({
      total: store.length,
      completed: store.filter((t) => t.status === 'completed').length,
      pending: store.filter((t) => t.status === 'pending').length,
      overdue: 0,
      completionRate: 0,
    })),
  };
  return { engine, store };
}

describe('Phase 3 Conversation Persistence, Tool Bridge & Cognitive Client', () => {
  it('runs v3 migration and manages persistent conversation history, summaries, retention, and clearing', async () => {
    const driver = new ConversationSqliteTestDriver();
    const applied = await runMigrations(driver);
    expect(applied).toEqual([1, 2, 3, 4, 5, 6]);
    expect(driver.tables.has('conversations')).toBe(true);
    expect(driver.tables.has('conversation_messages')).toBe(true);

    const repo = new ConversationRepository(async () => driver);
    const conv = await repo.getOrCreateActiveConversation();

    // Add 6 turns with explicit timestamps to test retention + context window summarization
    await repo.appendMessage(conv.id, {
      role: 'user',
      text: 'Old message',
      timestamp: '2026-01-01T10:00:00.000Z',
    });
    for (let i = 1; i <= 5; i += 1) {
      await repo.appendMessage(conv.id, {
        role: i % 2 === 1 ? 'user' : 'assistant',
        text: `Turn ${i}`,
        toolSummary: i === 2 ? 'create task: OK' : null,
        timestamp: `2026-12-05T10:0${i}:00.000Z`,
      });
    }

    await repo.setRetentionDays(conv.id, 30);
    const pruned = await repo.pruneExpiredMessages(conv.id, new Date('2026-12-05T12:00:00.000Z'));
    expect(pruned).toBe(1);

    const window = await repo.getContextWindow(conv.id, 3);
    expect(window.recentMessages).toHaveLength(3);
    expect(window.summary).toContain('User asked: Turn 1');

    await repo.clearConversation(conv.id);
    const afterClear = await repo.listMessages(conv.id);
    expect(afterClear).toHaveLength(0);
  });

  it('executes client tools, blocks duplicates/unconfirmed deletes, and handles ambiguous matches', async () => {
    const { engine, store } = makeFakeTaskEngine();
    const bridge = new ClientToolBridge(engine);

    // Create task
    const created = await bridge.executeToolCall({
      action_id: 'act-1',
      tool_name: 'create_task',
      arguments: { title: 'Review API design', priority: 'high', category: 'work' },
      requires_confirmation: false,
    });
    expect(created.success).toBe(true);
    expect(store).toHaveLength(1);

    // Duplicate action_id blocked
    const dup = await bridge.executeToolCall({
      action_id: 'act-1',
      tool_name: 'create_task',
      arguments: { title: 'Should not duplicate', priority: 'low' },
      requires_confirmation: false,
    });
    expect(dup.success).toBe(false);
    expect(dup.error).toContain('Duplicate');

    // Create second matching task -> test ambiguous match
    await bridge.executeToolCall({
      action_id: 'act-2',
      tool_name: 'create_task',
      arguments: { title: 'Review budget plan', priority: 'medium', category: 'finance' },
      requires_confirmation: false,
    });

    const ambiguous = await bridge.executeToolCall({
      action_id: 'act-3',
      tool_name: 'complete_task',
      arguments: { task_title: 'Review' },
      requires_confirmation: false,
    });
    expect(ambiguous.success).toBe(false);
    expect(ambiguous.error).toContain('Ambiguous');

    // Complete exact task, reopen, recommend next, and block unconfirmed delete
    const completed = await bridge.executeToolCall({
      action_id: 'act-4',
      tool_name: 'complete_task',
      arguments: { task_title: 'Review API design' },
      requires_confirmation: false,
    });
    expect(completed.success).toBe(true);

    const reopened = await bridge.executeToolCall({
      action_id: 'act-5',
      tool_name: 'reopen_task',
      arguments: { task_title: 'Review API design' },
      requires_confirmation: false,
    });
    expect(reopened.success).toBe(true);

    const blockedDelete = await bridge.executeToolCall(
      {
        action_id: 'act-6',
        tool_name: 'delete_task',
        arguments: { task_title: 'Review API design' },
        requires_confirmation: true,
      },
      false,
    );
    expect(blockedDelete.success).toBe(false);

    const confirmedDelete = await bridge.executeToolCall(
      {
        action_id: 'act-7',
        tool_name: 'delete_task',
        arguments: { task_title: 'Review API design' },
        requires_confirmation: true,
      },
      true,
    );
    expect(confirmedDelete.success).toBe(true);

    const failedCreate = await bridge.executeToolCall({
      action_id: 'act-8',
      tool_name: 'create_task',
      arguments: { title: '   ', priority: 'low' },
      requires_confirmation: false,
    });
    expect(failedCreate.success).toBe(false);
    expect(failedCreate.error).toContain('empty');
  });

  it('handles confirmation flows and offline errors in Phase3CognitiveEngine', async () => {
    const { engine } = makeFakeTaskEngine();
    const bridge = new ClientToolBridge(engine);
    const fakePrefsRepo = {
      getNotificationPreferences: async () => ({ ...DEFAULT_NOTIFICATION_PREFERENCES }),
    } as unknown as PreferencesRepository;
    const cog = new Phase3CognitiveEngine(bridge, () =>
      buildContextSnapshot(engine, fakePrefsRepo),
    );

    const originalFetch = globalThis.fetch;
    try {
      // Simulate offline/network failure
      globalThis.fetch = jest.fn(async () => {
        throw new Error('Network request failed');
      }) as unknown as typeof fetch;

      const status = await cog.checkStatus();
      expect(status.reachable).toBe(false);

      await expect(
        cog.sendMessage({
          conversationId: 'conv-test',
          message: 'Delete my task',
          languagePreference: 'en',
          history: [],
          summary: null,
        }),
      ).rejects.toThrow('Unable to reach LUNA right now');

      // Simulate backend requesting confirmation for delete_task
      globalThis.fetch = jest.fn(async () => ({
        ok: true,
        json: async () => ({
          conversation_id: 'conv-test',
          turn_id: 'turn-1',
          status: 'tool_calls_required',
          reply: '',
          model: 'gemini-2.5-flash',
          tool_calls: [
            {
              action_id: 'act-del-1',
              tool_name: 'delete_task',
              arguments: { task_title: 'Old item' },
              requires_confirmation: true,
              confirmation_reason: 'destructive_action',
              confirmation_summary: 'Delete "Old item" permanently?',
            },
          ],
        }),
      })) as unknown as typeof fetch;

      const outcome = await cog.sendMessage({
        conversationId: 'conv-test',
        message: 'Delete Old item',
        languagePreference: 'en',
        history: [],
        summary: null,
      });
      expect(outcome.status).toBe('confirmation_required');
      expect(outcome.pendingConfirmations).toHaveLength(1);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});
