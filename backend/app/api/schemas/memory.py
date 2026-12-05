"""Strongly typed Pydantic schemas for Memory Engine API endpoints."""

from __future__ import annotations

from typing import Any, Literal

from pydantic import BaseModel, Field

from app.engines.memory.models import (
    MemoryCategory,
    MemoryDeletionRecord,
    MemoryPreferencesRecord,
    MemoryRecord,
    MemorySourceType,
    MemoryStatus,
    ScoredMemoryRecord,
)


class MemoryStatusResponse(BaseModel):
    """Non-sensitive Memory Engine & Supabase schema health summary."""

    status: Literal["ready", "degraded"]
    supabase_configured: bool
    schema_ready: bool
    schema_detail: str | None = None
    embeddings_configured: bool
    embedding_model: str
    embedding_dimensions: int
    supported_categories: list[str]


class CreateMemoryRequest(BaseModel):
    """Explicit or programmatic request to persist a long-term memory."""

    content: str = Field(..., min_length=3, max_length=4000)
    category: MemoryCategory | None = None
    title: str | None = Field(default=None, max_length=240)
    summary: str | None = Field(default=None, max_length=600)
    tags: list[str] = Field(default_factory=list, max_length=10)
    importance: float = Field(default=0.75, ge=0.0, le=1.0)
    confidence: float = Field(default=0.9, ge=0.0, le=1.0)
    pinned: bool = False
    source_type: MemorySourceType = "explicit"
    source_conversation_id: str | None = Field(default=None, max_length=128)
    explicit_confirmed: bool = False
    metadata: dict[str, Any] = Field(default_factory=dict)


class MemoryMutationResponse(BaseModel):
    """Result of memory creation, merge, deduplication, or supersession."""

    action: Literal["created", "merged", "skipped_duplicate", "superseded"]
    reason: str
    memory: MemoryRecord
    superseded_memory_id: str | None = None


class ExtractMemoriesRequest(BaseModel):
    """Extract durable memories from a conversation turn or voice utterance."""

    user_text: str = Field(..., min_length=2, max_length=4000)
    assistant_text: str | None = Field(default=None, max_length=4000)
    conversation_id: str | None = Field(default=None, max_length=128)
    source_type: MemorySourceType = "conversation"


class ExtractMemoriesResponse(BaseModel):
    """Extracted and persisted memory mutations alongside filtered skips."""

    results: list[MemoryMutationResponse] = Field(default_factory=list)
    skipped_reasons: list[str] = Field(default_factory=list)


class SearchMemoriesRequest(BaseModel):
    """Semantic vector search across authenticated user's memories."""

    query: str = Field(..., max_length=1000)
    categories: list[MemoryCategory] | None = None
    limit: int = Field(default=8, ge=1, le=30)
    min_similarity: float = Field(default=0.25, ge=0.0, le=1.0)
    include_archived: bool = False
    record_usage: bool = True


class SearchMemoriesResponse(BaseModel):
    """Ranked semantic search results with optional formatted prompt context."""

    results: list[ScoredMemoryRecord] = Field(default_factory=list)
    used_vector_search: bool = False
    formatted_context: str = ""


class UpdateMemoryRequest(BaseModel):
    """Partial update request for a user-owned memory record."""

    title: str | None = Field(default=None, min_length=1, max_length=240)
    content: str | None = Field(default=None, min_length=3, max_length=4000)
    category: MemoryCategory | None = None
    tags: list[str] | None = Field(default=None, max_length=10)
    importance: float | None = Field(default=None, ge=0.0, le=1.0)
    pinned: bool | None = None
    status: MemoryStatus | None = None
    explicit_confirmed: bool = False


class MemoryStatsResponse(BaseModel):
    """Active counts partitioned by memory category."""

    total: int
    active: int
    pinned: int
    by_category: dict[str, int]


class ListMemoriesResponse(BaseModel):
    """List of user memories and category summary statistics."""

    memories: list[MemoryRecord] = Field(default_factory=list)
    stats: MemoryStatsResponse


class DeleteMemoryResponse(BaseModel):
    """Confirmation of individual or bulk memory deletion."""

    deleted: bool
    deleted_count: int = 1


class UpdateMemoryPreferencesRequest(BaseModel):
    """User privacy and retention preference update payload."""

    memory_enabled: bool = True
    auto_extract_enabled: bool = True
    explicit_only_mode: bool = False
    require_sensitive_confirmation: bool = True
    cloud_sync_enabled: bool = True
    retention_days: int | None = Field(default=None, ge=1, le=3650)
    excluded_categories: list[MemoryCategory] = Field(default_factory=list)


class MemoryPreferencesResponse(BaseModel):
    """Returned user memory privacy preferences."""

    preferences: MemoryPreferencesRecord


class SyncUpsertItem(BaseModel):
    """Locally created or updated offline memory queued for cloud reconciliation."""

    id: str = Field(..., min_length=1, max_length=128)
    title: str | None = Field(default=None, max_length=240)
    content: str = Field(..., min_length=3, max_length=4000)
    category: MemoryCategory | None = None
    tags: list[str] = Field(default_factory=list, max_length=10)
    importance: float = Field(default=0.75, ge=0.0, le=1.0)
    confidence: float = Field(default=0.9, ge=0.0, le=1.0)
    pinned: bool = False
    status: MemoryStatus = "active"
    source_type: MemorySourceType = "explicit"
    updated_at: str | None = None


class MemorySyncRequest(BaseModel):
    """Incremental bidirectional sync request from mobile SQLite cache."""

    device_id: str = Field(..., min_length=1, max_length=128)
    last_synced_at: str | None = None
    upserts: list[SyncUpsertItem] = Field(default_factory=list, max_length=100)
    deletions: list[str] = Field(default_factory=list, max_length=100)


class MemorySyncResponse(BaseModel):
    """Server-authoritative sync snapshot and tombstone feed."""

    synced_at: str
    applied_upserts: int
    applied_deletions: int
    memories: list[MemoryRecord] = Field(default_factory=list)
    tombstones: list[MemoryDeletionRecord] = Field(default_factory=list)
    preferences: MemoryPreferencesRecord
