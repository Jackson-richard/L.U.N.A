"""Typed domain models for L.U.N.A. Phase 6 Memory Engine."""

from __future__ import annotations

import hashlib
import re
from typing import Any, Literal

from pydantic import BaseModel, Field

MemoryCategory = Literal[
    "EPISODIC",
    "SEMANTIC",
    "PREFERENCE",
    "PROCEDURAL",
    "GOAL",
    "INSTRUCTION",
    "RELATIONSHIP",
]

ALL_MEMORY_CATEGORIES: tuple[MemoryCategory, ...] = (
    "EPISODIC",
    "SEMANTIC",
    "PREFERENCE",
    "PROCEDURAL",
    "GOAL",
    "INSTRUCTION",
    "RELATIONSHIP",
)

MemorySourceType = Literal[
    "explicit",
    "conversation",
    "voice",
    "proactive",
    "task_pattern",
    "import",
]

MemoryStatus = Literal["active", "archived", "superseded", "deleted"]


def compute_memory_content_hash(category: str, content: str) -> str:
    """Compute a deterministic SHA-256 hash of normalized (category, content)."""
    normalized = re.sub(r"\s+", " ", content.strip().lower())
    payload = f"{category.upper()}::{normalized}"
    return hashlib.sha256(payload.encode("utf-8")).hexdigest()


class MemoryRecord(BaseModel):
    """Canonical user-owned long-term memory record."""

    id: str
    user_id: str
    category: MemoryCategory
    title: str
    content: str
    summary: str | None = None
    tags: list[str] = Field(default_factory=list)
    importance: float = Field(default=0.5, ge=0.0, le=1.0)
    confidence: float = Field(default=0.8, ge=0.0, le=1.0)
    source_type: MemorySourceType = "explicit"
    source_conversation_id: str | None = None
    pinned: bool = False
    status: MemoryStatus = "active"
    superseded_by: str | None = None
    access_count: int = 0
    last_accessed_at: str | None = None
    expires_at: str | None = None
    content_hash: str
    metadata: dict[str, Any] = Field(default_factory=dict)
    created_at: str
    updated_at: str


class ScoredMemoryRecord(BaseModel):
    """Memory record enriched with semantic similarity and composite relevance rank."""

    memory: MemoryRecord
    similarity: float = 0.0
    relevance_score: float = 0.0


class MemoryPreferencesRecord(BaseModel):
    """User privacy, capture, and retention preferences."""

    user_id: str
    memory_enabled: bool = True
    auto_extract_enabled: bool = True
    explicit_only_mode: bool = False
    require_sensitive_confirmation: bool = True
    cloud_sync_enabled: bool = True
    retention_days: int | None = None
    excluded_categories: list[MemoryCategory] = Field(default_factory=list)
    updated_at: str | None = None


class MemoryDeletionRecord(BaseModel):
    """Tombstone row used for multi-device offline cache deletion sync."""

    id: str
    user_id: str
    memory_id: str
    reason: str = "user_deleted"
    deleted_at: str


class ExtractedMemoryCandidate(BaseModel):
    """Structured memory candidate proposed for storage before conflict resolution."""

    category: MemoryCategory
    title: str = Field(..., min_length=1, max_length=240)
    content: str = Field(..., min_length=1, max_length=4000)
    summary: str | None = Field(default=None, max_length=400)
    tags: list[str] = Field(default_factory=list, max_length=10)
    importance: float = Field(default=0.6, ge=0.0, le=1.0)
    confidence: float = Field(default=0.85, ge=0.0, le=1.0)
    pinned: bool = False
    source_type: MemorySourceType = "conversation"
    source_conversation_id: str | None = None
    source_excerpt: str | None = None


class ConflictResolutionOutcome(BaseModel):
    """Result of comparing a candidate memory against existing active memories."""

    decision: Literal["create", "skip_duplicate", "merge_existing", "supersede_existing"]
    target_memory_id: str | None = None
    reason: str
    merged_content: str | None = None
    merged_tags: list[str] = Field(default_factory=list)
    merged_importance: float | None = None
    merged_confidence: float | None = None
