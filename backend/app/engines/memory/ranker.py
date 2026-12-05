"""Composite ranking balancing semantic similarity, importance, recency, and instructions."""

from __future__ import annotations

import math
from datetime import datetime, timezone

from app.engines.memory.models import MemoryRecord, ScoredMemoryRecord


def _parse_iso(ts: str | None) -> datetime | None:
    if not ts:
        return None
    try:
        cleaned = ts.replace("Z", "+00:00")
        parsed = datetime.fromisoformat(cleaned)
        return parsed if parsed.tzinfo else parsed.replace(tzinfo=timezone.utc)
    except ValueError:
        return None


class MemoryRanker:
    """Ranks candidate memories using weighted relevance signals."""

    @staticmethod
    def score_memory(
        memory: MemoryRecord,
        similarity: float,
        *,
        now: datetime | None = None,
    ) -> float:
        ref = now or datetime.now(timezone.utc)
        anchor = _parse_iso(memory.last_accessed_at) or _parse_iso(memory.updated_at) or ref
        age_days = max(0.0, (ref - anchor).total_seconds() / 86400.0)
        recency = math.exp(-age_days / 45.0)
        usage_bonus = min(memory.access_count, 10) / 10.0

        score = (
            max(0.0, min(1.0, similarity)) * 0.48
            + memory.importance * 0.22
            + memory.confidence * 0.12
            + recency * 0.12
            + usage_bonus * 0.06
        )

        if memory.pinned:
            score += 0.15
        if memory.category == "INSTRUCTION":
            score += 0.10
        elif memory.category == "PREFERENCE":
            score += 0.04

        return round(min(1.5, score), 4)

    def rank(
        self,
        items: list[tuple[MemoryRecord, float]],
        *,
        limit: int = 10,
        now: datetime | None = None,
    ) -> list[ScoredMemoryRecord]:
        ref = now or datetime.now(timezone.utc)
        scored: list[ScoredMemoryRecord] = []
        seen_ids: set[str] = set()

        for memory, sim in items:
            if memory.id in seen_ids or memory.status in {"deleted", "superseded"}:
                continue
            expires = _parse_iso(memory.expires_at)
            if expires is not None and expires <= ref:
                continue
            seen_ids.add(memory.id)
            scored.append(
                ScoredMemoryRecord(
                    memory=memory,
                    similarity=round(max(0.0, min(1.0, sim)), 4),
                    relevance_score=self.score_memory(memory, sim, now=ref),
                )
            )

        scored.sort(key=lambda s: (s.relevance_score, s.memory.updated_at), reverse=True)
        return scored[: max(1, limit)]
