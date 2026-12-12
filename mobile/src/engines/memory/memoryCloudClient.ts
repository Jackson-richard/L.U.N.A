import {
  buildBackendHeaders,
  normalizeBackendError,
  resolveBackendUrl,
} from '@/core/backendClient';
import { AppConfig } from '@/core/config';
import type {
  MemoryCategory,
  MemoryItem,
  MemoryPrivacyPreferences,
  MemorySourceType,
  MemoryStatus,
  ScoredMemoryItem,
} from '@/core/types';

export interface BackendMemoryRecordDto {
  id: string;
  user_id: string;
  category: MemoryCategory;
  title: string;
  content: string;
  summary: string | null;
  tags: string[];
  importance: number;
  confidence: number;
  source_type: MemorySourceType;
  source_conversation_id: string | null;
  pinned: boolean;
  status: MemoryStatus;
  superseded_by: string | null;
  access_count: number;
  last_accessed_at: string | null;
  expires_at: string | null;
  content_hash: string;
  created_at: string;
  updated_at: string;
}

export interface BackendMemoryPreferencesDto {
  user_id: string;
  memory_enabled: boolean;
  auto_extract_enabled: boolean;
  explicit_only_mode: boolean;
  require_sensitive_confirmation: boolean;
  cloud_sync_enabled: boolean;
  retention_days: number | null;
  excluded_categories: MemoryCategory[];
}

export function dtoToMemoryItem(dto: BackendMemoryRecordDto): MemoryItem {
  return {
    id: dto.id,
    userId: dto.user_id,
    category: dto.category,
    title: dto.title,
    content: dto.content,
    summary: dto.summary,
    tags: dto.tags ?? [],
    importance: dto.importance,
    confidence: dto.confidence,
    sourceType: dto.source_type,
    sourceConversationId: dto.source_conversation_id,
    pinned: dto.pinned,
    status: dto.status,
    supersededBy: dto.superseded_by,
    accessCount: dto.access_count,
    lastAccessedAt: dto.last_accessed_at,
    expiresAt: dto.expires_at,
    contentHash: dto.content_hash,
    syncState: 'synced',
    createdAt: dto.created_at,
    updatedAt: dto.updated_at,
  };
}

export function dtoToPreferences(dto: BackendMemoryPreferencesDto): MemoryPrivacyPreferences {
  return {
    memoryEnabled: dto.memory_enabled,
    autoExtractEnabled: dto.auto_extract_enabled,
    explicitOnlyMode: dto.explicit_only_mode,
    requireSensitiveConfirmation: dto.require_sensitive_confirmation,
    cloudSyncEnabled: dto.cloud_sync_enabled,
    retentionDays: dto.retention_days,
    excludedCategories: dto.excluded_categories ?? [],
  };
}

async function parseMemoryApiError(res: Response): Promise<string> {
  try {
    const body = (await res.json()) as { error?: { message?: string }; detail?: string };
    if (body.error?.message) return body.error.message;
    if (body.detail) return body.detail;
  } catch {
    // ignore JSON error
  }
  return `Memory backend error (${res.status}).`;
}

export class MemoryCloudClient {
  private async request<T>(
    path: string,
    options: { method: string; accessToken?: string; body?: unknown },
  ): Promise<T> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), AppConfig.memoryRequestTimeoutMs);
    try {
      const headers = await buildBackendHeaders({ accessToken: options.accessToken });
      const response = await fetch(resolveBackendUrl(path), {
        method: options.method,
        headers,
        body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
        signal: controller.signal,
      });
      if (!response.ok) {
        throw new Error(await parseMemoryApiError(response));
      }
      return (await response.json()) as T;
    } catch (err) {
      throw normalizeBackendError(err, 'Unable to reach memory cloud service.');
    } finally {
      clearTimeout(timer);
    }
  }

  async checkStatus(): Promise<{
    status: 'ready' | 'degraded';
    supabase_configured: boolean;
    schema_ready: boolean;
    schema_detail: string | null;
    embedding_model: string;
  }> {
    return this.request('/api/v1/memory/status', { method: 'GET' });
  }

  async listMemories(accessToken: string): Promise<{ memories: MemoryItem[]; total: number }> {
    const data = await this.request<{
      memories: BackendMemoryRecordDto[];
      stats: { total: number };
    }>('/api/v1/memory', { method: 'GET', accessToken });
    return {
      memories: data.memories.map(dtoToMemoryItem),
      total: data.stats.total,
    };
  }

  async createMemory(
    accessToken: string,
    payload: {
      content: string;
      category?: MemoryCategory;
      title?: string;
      tags?: string[];
      importance?: number;
      confidence?: number;
      pinned?: boolean;
      sourceType?: MemorySourceType;
      sourceConversationId?: string | null;
      explicitConfirmed?: boolean;
    },
  ): Promise<{ action: string; reason: string; memory: MemoryItem }> {
    const data = await this.request<{
      action: string;
      reason: string;
      memory: BackendMemoryRecordDto;
    }>('/api/v1/memory', {
      method: 'POST',
      accessToken,
      body: {
        content: payload.content,
        category: payload.category,
        title: payload.title,
        tags: payload.tags ?? [],
        importance: payload.importance ?? 0.75,
        confidence: payload.confidence ?? 0.9,
        pinned: payload.pinned ?? false,
        source_type: payload.sourceType ?? 'explicit',
        source_conversation_id: payload.sourceConversationId ?? null,
        explicit_confirmed: payload.explicitConfirmed ?? false,
      },
    });
    return {
      action: data.action,
      reason: data.reason,
      memory: dtoToMemoryItem(data.memory),
    };
  }

  async searchMemories(
    accessToken: string,
    query: string,
    categories?: MemoryCategory[],
    limit: number = 8,
  ): Promise<{ results: ScoredMemoryItem[]; usedVectorSearch: boolean; formattedContext: string }> {
    const data = await this.request<{
      results: { memory: BackendMemoryRecordDto; similarity: number; relevance_score: number }[];
      used_vector_search: boolean;
      formatted_context: string;
    }>('/api/v1/memory/search', {
      method: 'POST',
      accessToken,
      body: { query, categories: categories ?? null, limit },
    });
    return {
      results: data.results.map((r) => ({
        memory: dtoToMemoryItem(r.memory),
        similarity: r.similarity,
        relevanceScore: r.relevance_score,
      })),
      usedVectorSearch: data.used_vector_search,
      formattedContext: data.formatted_context,
    };
  }

  async updateMemory(
    accessToken: string,
    memoryId: string,
    patch: Partial<{
      title: string;
      content: string;
      category: MemoryCategory;
      pinned: boolean;
      importance: number;
      status: MemoryStatus;
    }>,
  ): Promise<MemoryItem> {
    const data = await this.request<BackendMemoryRecordDto>(`/api/v1/memory/${memoryId}`, {
      method: 'PATCH',
      accessToken,
      body: { ...patch, explicit_confirmed: true },
    });
    return dtoToMemoryItem(data);
  }

  async deleteMemory(accessToken: string, memoryId: string): Promise<void> {
    await this.request(`/api/v1/memory/${memoryId}`, { method: 'DELETE', accessToken });
  }

  async deleteAll(accessToken: string): Promise<number> {
    const res = await this.request<{ deleted_count: number }>('/api/v1/memory?confirm=true', {
      method: 'DELETE',
      accessToken,
    });
    return res.deleted_count;
  }

  async extractFromTurn(
    accessToken: string,
    payload: {
      userText: string;
      assistantText?: string;
      conversationId?: string;
      sourceType?: MemorySourceType;
    },
  ): Promise<{ created: MemoryItem[]; skippedReasons: string[] }> {
    const res = await this.request<{
      results: { memory: BackendMemoryRecordDto }[];
      skipped_reasons: string[];
    }>('/api/v1/memory/extract', {
      method: 'POST',
      accessToken,
      body: {
        user_text: payload.userText,
        assistant_text: payload.assistantText ?? null,
        conversation_id: payload.conversationId ?? null,
        source_type: payload.sourceType ?? 'conversation',
      },
    });
    return {
      created: res.results.map((r) => dtoToMemoryItem(r.memory)),
      skippedReasons: res.skipped_reasons ?? [],
    };
  }

  async syncBatch(
    accessToken: string,
    payload: {
      deviceId: string;
      lastSyncedAt: string | null;
      upserts: MemoryItem[];
      deletions: string[];
    },
  ): Promise<{
    syncedAt: string;
    memories: MemoryItem[];
    tombstoneIds: string[];
    preferences: MemoryPrivacyPreferences;
  }> {
    const res = await this.request<{
      synced_at: string;
      memories: BackendMemoryRecordDto[];
      tombstones: { memory_id: string }[];
      preferences: BackendMemoryPreferencesDto;
    }>('/api/v1/memory/sync', {
      method: 'POST',
      accessToken,
      body: {
        device_id: payload.deviceId,
        last_synced_at: payload.lastSyncedAt,
        upserts: payload.upserts.map((m) => ({
          id: m.id,
          title: m.title,
          content: m.content,
          category: m.category,
          tags: m.tags,
          importance: m.importance,
          confidence: m.confidence,
          pinned: m.pinned,
          status: m.status,
          source_type: m.sourceType,
          updated_at: m.updatedAt,
        })),
        deletions: payload.deletions,
      },
    });
    return {
      syncedAt: res.synced_at,
      memories: res.memories.map(dtoToMemoryItem),
      tombstoneIds: res.tombstones.map((t) => t.memory_id),
      preferences: dtoToPreferences(res.preferences),
    };
  }

  async updatePreferences(
    accessToken: string,
    prefs: MemoryPrivacyPreferences,
  ): Promise<MemoryPrivacyPreferences> {
    const res = await this.request<{ preferences: BackendMemoryPreferencesDto }>(
      '/api/v1/memory/preferences',
      {
        method: 'PUT',
        accessToken,
        body: {
          memory_enabled: prefs.memoryEnabled,
          auto_extract_enabled: prefs.autoExtractEnabled,
          explicit_only_mode: prefs.explicitOnlyMode,
          require_sensitive_confirmation: prefs.requireSensitiveConfirmation,
          cloud_sync_enabled: prefs.cloudSyncEnabled,
          retention_days: prefs.retentionDays,
          excluded_categories: prefs.excludedCategories,
        },
      },
    );
    return dtoToPreferences(res.preferences);
  }

  async exportData(accessToken: string): Promise<Record<string, unknown>> {
    return this.request<Record<string, unknown>>('/api/v1/memory/export', {
      method: 'GET',
      accessToken,
    });
  }
}

export const memoryCloudClient = new MemoryCloudClient();
