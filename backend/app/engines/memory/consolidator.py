"""Periodic memory consolidation & expiry pruning helper."""

from __future__ import annotations

from datetime import datetime, timezone

from app.engines.memory.embeddings import cosine_similarity
from app.engines.memory.models import MemoryRecord


class MemoryConsolidator:
    """Identifies stale expired items and redundant unpinned fragments for archiving."""

    @staticmethod
    def find_expired_memory_ids(
        memories: list[MemoryRecord],
        *,
        now: datetime | None = None,
    ) -> list[str]:
        ref = now or datetime.now(timezone.utc)
        expired: list[str] = []
        for mem in memories:
            if mem.pinned or mem.category == "INSTRUCTION" or mem.status != "active":
                continue
            if not mem.expires_at:
                continue
            try:
                dt = datetime.fromisoformat(mem.expires_at.replace("Z", "+00:00"))
                if dt.tzinfo is None:
                    dt = dt.replace(tzinfo=timezone.utc)
                if dt <= ref:
                    expired.append(mem.id)
            except ValueError:
                continue
        return expired

    @staticmethod
    def find_redundant_low_importance_ids(
        memories: list[MemoryRecord],
        embeddings_by_id: dict[str, list[float]],
        *,
        similarity_threshold: float = 0.92,
    ) -> list[str]:
        """Return lower-importance non-pinned duplicate IDs safe to archive."""
        candidates = [
            m
            for m in memories
            if m.status == "active" and not m.pinned and m.category == "EPISODIC"
        ]
        candidates.sort(key=lambda m: (m.importance, m.confidence, m.updated_at), reverse=True)
        redundant: list[str] = []
        kept_ids: list[str] = []

        for mem in candidates:
            vec = embeddings_by_id.get(mem.id)
            if vec is None:
                continue
            is_dup = False
            for kept_id in kept_ids:
                kept_vec = embeddings_by_id.get(kept_id)
                if (
                    kept_vec is not None
                    and cosine_similarity(vec, kept_vec) >= similarity_threshold
                ):
                    is_dup = True
                    break
            if is_dup and mem.importance < 0.7:
                redundant.append(mem.id)
            else:
                kept_ids.append(mem.id)

        return redundant
