import { AppConfig } from '@/core/config';
import type { ConversationRecord, ConversationTurn } from '@/core/types';
import { getLunaDatabase, type SqliteExecutor } from '@/database/sqliteClient';

interface ConversationRow {
  id: string;
  title: string;
  summary: string | null;
  retention_days: number;
  created_at: string;
  updated_at: string;
}

interface ConversationMessageRow {
  id: string;
  conversation_id: string;
  role: 'user' | 'assistant';
  text: string;
  model: string | null;
  tool_summary: string | null;
  created_at: string;
}

export interface ConversationContextWindow {
  conversation: ConversationRecord;
  recentMessages: { role: 'user' | 'assistant'; text: string; timestamp: string }[];
  summary: string | null;
}

function mapConversation(row: ConversationRow): ConversationRecord {
  return {
    id: row.id,
    title: row.title,
    summary: row.summary,
    retentionDays: row.retention_days,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapMessage(row: ConversationMessageRow): ConversationTurn {
  return {
    id: row.id,
    conversationId: row.conversation_id,
    speaker: row.role === 'user' ? 'user' : 'luna',
    text: row.text,
    timestamp: row.created_at,
    simulated: false,
    model: row.model,
    toolSummary: row.tool_summary,
  };
}

function summarizeDroppedTurns(
  existingSummary: string | null,
  dropped: ConversationTurn[],
): string {
  const highlights = dropped
    .filter((t) => t.speaker === 'user' || Boolean(t.toolSummary))
    .slice(-8)
    .map((t) => {
      const prefix = t.speaker === 'user' ? 'User asked' : 'LUNA action';
      const snippet = t.toolSummary ? t.toolSummary : t.text.slice(0, 90);
      return `${prefix}: ${snippet}`;
    });

  const merged = [existingSummary, ...highlights].filter(Boolean).join(' | ');
  return merged.slice(-1500);
}

export class ConversationRepository {
  constructor(private readonly getDb: () => Promise<SqliteExecutor> = getLunaDatabase) {}

  async getOrCreateActiveConversation(): Promise<ConversationRecord> {
    const db = await this.getDb();
    const existing = await db.getFirstAsync<ConversationRow>(
      'SELECT * FROM conversations ORDER BY updated_at DESC LIMIT 1',
    );
    if (existing) {
      return mapConversation(existing);
    }

    const id = `conv-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const now = new Date().toISOString();
    await db.runAsync(
      `INSERT INTO conversations (id, title, summary, retention_days, created_at, updated_at)
       VALUES (?, ?, NULL, ?, ?, ?)`,
      id,
      'Companion Session',
      AppConfig.defaultConversationRetentionDays,
      now,
      now,
    );

    return {
      id,
      title: 'Companion Session',
      summary: null,
      retentionDays: AppConfig.defaultConversationRetentionDays,
      createdAt: now,
      updatedAt: now,
    };
  }

  async listMessages(conversationId: string): Promise<ConversationTurn[]> {
    const db = await this.getDb();
    const rows = await db.getAllAsync<ConversationMessageRow>(
      'SELECT * FROM conversation_messages WHERE conversation_id = ? ORDER BY created_at ASC',
      conversationId,
    );
    return rows.map(mapMessage);
  }

  async appendMessage(
    conversationId: string,
    input: {
      role: 'user' | 'assistant';
      text: string;
      model?: string | null;
      toolSummary?: string | null;
      timestamp?: string;
    },
  ): Promise<ConversationTurn> {
    const db = await this.getDb();
    const id = `msg-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const createdAt = input.timestamp ?? new Date().toISOString();

    await db.runAsync(
      `INSERT INTO conversation_messages (id, conversation_id, role, text, model, tool_summary, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      id,
      conversationId,
      input.role,
      input.text,
      input.model ?? null,
      input.toolSummary ?? null,
      createdAt,
    );

    await db.runAsync(
      'UPDATE conversations SET updated_at = ? WHERE id = ?',
      createdAt,
      conversationId,
    );

    return {
      id,
      conversationId,
      speaker: input.role === 'user' ? 'user' : 'luna',
      text: input.text,
      timestamp: createdAt,
      simulated: false,
      model: input.model ?? null,
      toolSummary: input.toolSummary ?? null,
    };
  }

  async getContextWindow(
    conversationId: string,
    maxMessages: number = 14,
  ): Promise<ConversationContextWindow> {
    const db = await this.getDb();
    const convRow = await db.getFirstAsync<ConversationRow>(
      'SELECT * FROM conversations WHERE id = ?',
      conversationId,
    );
    const conversation = convRow
      ? mapConversation(convRow)
      : await this.getOrCreateActiveConversation();

    const allMessages = await this.listMessages(conversation.id);
    if (allMessages.length <= maxMessages) {
      return {
        conversation,
        recentMessages: allMessages.map((m) => ({
          role: m.speaker === 'user' ? 'user' : 'assistant',
          text: m.text,
          timestamp: m.timestamp,
        })),
        summary: conversation.summary,
      };
    }

    const splitIndex = allMessages.length - maxMessages;
    const dropped = allMessages.slice(0, splitIndex);
    const kept = allMessages.slice(splitIndex);
    const updatedSummary = summarizeDroppedTurns(conversation.summary, dropped);

    await db.runAsync(
      'UPDATE conversations SET summary = ?, updated_at = ? WHERE id = ?',
      updatedSummary,
      new Date().toISOString(),
      conversation.id,
    );

    return {
      conversation: { ...conversation, summary: updatedSummary },
      recentMessages: kept.map((m) => ({
        role: m.speaker === 'user' ? 'user' : 'assistant',
        text: m.text,
        timestamp: m.timestamp,
      })),
      summary: updatedSummary,
    };
  }

  async setRetentionDays(conversationId: string, days: number): Promise<void> {
    const db = await this.getDb();
    const safeDays = Math.max(0, Math.round(days));
    await db.runAsync(
      'UPDATE conversations SET retention_days = ?, updated_at = ? WHERE id = ?',
      safeDays,
      new Date().toISOString(),
      conversationId,
    );
  }

  async pruneExpiredMessages(conversationId: string, now: Date = new Date()): Promise<number> {
    const db = await this.getDb();
    const convRow = await db.getFirstAsync<ConversationRow>(
      'SELECT * FROM conversations WHERE id = ?',
      conversationId,
    );
    if (!convRow || convRow.retention_days <= 0) {
      return 0;
    }

    const cutoffIso = new Date(
      now.getTime() - convRow.retention_days * 24 * 60 * 60 * 1000,
    ).toISOString();
    const res = await db.runAsync(
      'DELETE FROM conversation_messages WHERE conversation_id = ? AND created_at < ?',
      conversationId,
      cutoffIso,
    );
    return res.changes;
  }

  async clearConversation(conversationId: string): Promise<void> {
    const db = await this.getDb();
    await db.runAsync('DELETE FROM conversation_messages WHERE conversation_id = ?', conversationId);
    await db.runAsync(
      'UPDATE conversations SET summary = NULL, updated_at = ? WHERE id = ?',
      new Date().toISOString(),
      conversationId,
    );
  }
}

export const conversationRepository = new ConversationRepository();
