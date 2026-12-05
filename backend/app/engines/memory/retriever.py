"""Semantic memory retrieval with pgvector search and graceful keyword fallback."""

from __future__ import annotations

import re

from app.core.auth import AuthenticatedUser
from app.engines.memory.embeddings import EmbeddingService
from app.engines.memory.models import MemoryCategory, MemoryRecord, ScoredMemoryRecord
from app.engines.memory.ranker import MemoryRanker
from app.engines.memory.repository import SupabaseMemoryRepository


class SemanticRetriever:
    """Retrieves and ranks relevant memories for a query or user context."""

    def __init__(
        self,
        *,
        embeddings: EmbeddingService,
        repository: SupabaseMemoryRepository,
        ranker: MemoryRanker | None = None,
    ) -> None:
        self.embeddings = embeddings
        self.repository = repository
        self.ranker = ranker or MemoryRanker()

    async def search(
        self,
        user: AuthenticatedUser,
        *,
        query: str,
        categories: list[MemoryCategory] | None = None,
        limit: int = 8,
        min_similarity: float = 0.25,
        include_archived: bool = False,
        record_usage: bool = True,
    ) -> tuple[list[ScoredMemoryRecord], bool]:
        """Return (ranked_memories, used_vector_search)."""
        cleaned = query.strip()
        if not cleaned:
            rows = await self.repository.list_memories(
                user,
                category=categories[0] if categories and len(categories) == 1 else None,
                status_filter=None if include_archived else "active",
                limit=limit,
            )
            ranked = self.ranker.rank([(m, 0.5) for m in rows], limit=limit)
            return ranked, False

        used_vector = False
        candidates: list[tuple[MemoryRecord, float]] = []

        if self.embeddings.is_configured:
            try:
                query_vec = await self.embeddings.embed_text(cleaned)
                matches = await self.repository.match_memories(
                    user,
                    query_embedding=query_vec,
                    match_count=max(limit * 2, 12),
                    categories=categories,
                    min_similarity=min_similarity,
                    include_archived=include_archived,
                )
                candidates = [(s.memory, s.similarity) for s in matches]
                used_vector = True
            except Exception:
                # Fall back to lexical retrieval if embedding rate-limit/timeout occurs
                used_vector = False

        if not used_vector:
            all_active = await self.repository.list_memories(
                user,
                status_filter=None if include_archived else "active",
                limit=100,
            )
            if categories:
                all_active = [m for m in all_active if m.category in categories]
            candidates = self._lexical_score(cleaned, all_active)

        # Always include top pinned INSTRUCTIONS even if cosine distance wasn't tight
        try:
            pinned_items = await self.repository.list_memories(
                user, pinned_only=True, status_filter="active", limit=6
            )
            existing_ids = {m.id for m, _ in candidates}
            for pin in pinned_items:
                if pin.id not in existing_ids and (not categories or pin.category in categories):
                    candidates.append((pin, 0.65))
        except Exception:
            pass

        ranked = self.ranker.rank(candidates, limit=limit)
        if record_usage and ranked:
            try:
                await self.repository.record_access(
                    user, [item.memory.id for item in ranked]
                )
            except Exception:
                pass
        return ranked, used_vector

    @staticmethod
    def _lexical_score(
        query: str, memories: list[MemoryRecord]
    ) -> list[tuple[MemoryRecord, float]]:
        tokens = set(re.findall(r"[a-z0-9]{3,}", query.lower()))
        scored: list[tuple[MemoryRecord, float]] = []
        for mem in memories:
            hay = f"{mem.title} {mem.content} {' '.join(mem.tags)}".lower()
            hay_tokens = set(re.findall(r"[a-z0-9]{3,}", hay))
            if not tokens:
                sim = 0.45 if mem.pinned else 0.25
            else:
                overlap = len(tokens & hay_tokens)
                sim = overlap / max(1, len(tokens))
                if query.lower() in hay:
                    sim = max(sim, 0.85)
            if sim > 0.05 or mem.pinned:
                scored.append((mem, min(1.0, sim)))
        return scored
