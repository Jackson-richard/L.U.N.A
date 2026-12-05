"""Duplicate, merge, and contradiction resolution across user memories."""

from __future__ import annotations

import json
import re

from google import genai
from google.genai import types
from pydantic import BaseModel

from app.core.config import Settings
from app.engines.memory.models import (
    ConflictResolutionOutcome,
    ExtractedMemoryCandidate,
    MemoryRecord,
    ScoredMemoryRecord,
    compute_memory_content_hash,
)

_ANTONYM_PAIRS: tuple[tuple[str, str], ...] = (
    ("morning", "night"),
    ("mornings", "evenings"),
    ("early", "late"),
    ("english", "tamil"),
    ("formal", "casual"),
    ("concise", "detailed"),
    ("coffee", "tea"),
    ("prefer", "avoid"),
    ("enable", "disable"),
)


class _ContradictionJudgment(BaseModel):
    relation: str  # "duplicate" | "compatible_merge" | "contradicts" | "unrelated"
    merged_content: str | None = None
    reason: str = ""


class ConflictResolver:
    """Detects duplicates, complementary updates, and contradicting preferences."""

    def __init__(self, settings: Settings, client: genai.Client | None = None) -> None:
        self.settings = settings
        self._client = client

    @staticmethod
    def _heuristic_contradiction(new_text: str, old_text: str) -> bool:
        a = new_text.lower()
        b = old_text.lower()
        for left, right in _ANTONYM_PAIRS:
            if (left in a and right in b) or (right in a and left in b):
                return True
        if ("don't " in a or "not " in a or "never " in a) != (
            "don't " in b or "not " in b or "never " in b
        ):
            # Shared topic tokens suggest opposite polarity
            words_a = set(re.findall(r"[a-z]{4,}", a)) - {"always", "never", "prefer", "dont"}
            words_b = set(re.findall(r"[a-z]{4,}", b)) - {"always", "never", "prefer", "dont"}
            if len(words_a & words_b) >= 2:
                return True
        return False

    async def resolve(
        self,
        candidate: ExtractedMemoryCandidate,
        similar_memories: list[ScoredMemoryRecord],
    ) -> ConflictResolutionOutcome:
        """Compare candidate memory against existing matches to prevent duplicates/conflicts."""
        candidate_hash = compute_memory_content_hash(candidate.category, candidate.content)

        # 1. Exact deduplication by normalized hash
        for item in similar_memories:
            existing = item.memory
            if existing.content_hash == candidate_hash:
                return ConflictResolutionOutcome(
                    decision="skip_duplicate",
                    target_memory_id=existing.id,
                    reason="Exact normalized duplicate already exists.",
                )

        # 2. Evaluate semantic neighbors
        top_matches = sorted(similar_memories, key=lambda x: x.similarity, reverse=True)[:3]
        for item in top_matches:
            existing: MemoryRecord = item.memory
            sim = item.similarity

            # Protect explicit pinned / instruction memories from weak implicit overrides
            is_candidate_explicit = candidate.source_type == "explicit"
            if (
                (existing.pinned or existing.category == "INSTRUCTION")
                and not is_candidate_explicit
                and sim >= 0.72
            ):
                if self._heuristic_contradiction(candidate.content, existing.content):
                    return ConflictResolutionOutcome(
                        decision="skip_duplicate",
                        target_memory_id=existing.id,
                        reason=(
                            "Preserved pinned or explicit instruction over implicit inference."
                        ),
                    )

            # Near-identical duplicate -> merge tags/confidence without cloning row
            if sim >= 0.90 and existing.category == candidate.category:
                merged_tags = sorted(set(existing.tags) | set(candidate.tags))[:10]
                return ConflictResolutionOutcome(
                    decision="merge_existing",
                    target_memory_id=existing.id,
                    reason=f"High semantic similarity ({sim:.2f}) merged into existing memory.",
                    merged_content=existing.content
                    if len(existing.content) >= len(candidate.content)
                    else candidate.content,
                    merged_tags=merged_tags,
                    merged_importance=max(existing.importance, candidate.importance),
                    merged_confidence=min(
                        1.0, max(existing.confidence, candidate.confidence) + 0.03
                    ),
                )

            # Contradiction / evolution candidate (same domain or high overlap)
            if sim >= 0.70 and existing.category in {
                "PREFERENCE",
                "GOAL",
                "INSTRUCTION",
                "RELATIONSHIP",
                "SEMANTIC",
            }:
                judgment = await self._judge_pair(candidate, existing)
                if judgment.relation == "duplicate":
                    return ConflictResolutionOutcome(
                        decision="skip_duplicate",
                        target_memory_id=existing.id,
                        reason=judgment.reason or "Semantically duplicate fact.",
                    )
                if judgment.relation == "compatible_merge":
                    merged_tags = sorted(set(existing.tags) | set(candidate.tags))[:10]
                    return ConflictResolutionOutcome(
                        decision="merge_existing",
                        target_memory_id=existing.id,
                        reason=judgment.reason or "Merged compatible details.",
                        merged_content=judgment.merged_content or candidate.content,
                        merged_tags=merged_tags,
                        merged_importance=max(existing.importance, candidate.importance),
                        merged_confidence=max(existing.confidence, candidate.confidence),
                    )
                if judgment.relation == "contradicts":
                    return ConflictResolutionOutcome(
                        decision="supersede_existing",
                        target_memory_id=existing.id,
                        reason=(
                            judgment.reason
                            or "New memory supersedes contradicting older state."
                        ),
                    )

        return ConflictResolutionOutcome(
            decision="create",
            reason="Novel memory candidate approved for creation.",
        )

    async def _judge_pair(
        self, candidate: ExtractedMemoryCandidate, existing: MemoryRecord
    ) -> _ContradictionJudgment:
        if self._heuristic_contradiction(candidate.content, existing.content):
            return _ContradictionJudgment(
                relation="contradicts",
                reason="Detected conflicting preference or negation pattern.",
            )

        api_key = (self.settings.gemini_api_key or "").strip()
        if not api_key and self._client is None:
            return _ContradictionJudgment(
                relation="unrelated",
                reason="No AI client configured for deep conflict judgment.",
            )

        client = self._client or genai.Client(api_key=api_key)
        prompt = (
            "Compare OLD_MEMORY and NEW_CANDIDATE for the same user.\n"
            "Decide if NEW_CANDIDATE is:\n"
            "- duplicate (says the same thing)\n"
            "- compatible_merge (adds harmless detail to OLD_MEMORY)\n"
            "- contradicts (updates or reverses OLD_MEMORY, e.g. changed time/city/preference)\n"
            "- unrelated (distinct facts)\n\n"
            f"OLD_MEMORY [{existing.category}]: {existing.content}\n"
            f"NEW_CANDIDATE [{candidate.category}]: {candidate.content}"
        )
        try:
            response = await client.aio.models.generate_content(
                model=self.settings.gemini_fallback_model or self.settings.gemini_model,
                contents=prompt,
                config=types.GenerateContentConfig(
                    temperature=0.0,
                    response_mime_type="application/json",
                    response_schema=_ContradictionJudgment,
                ),
            )
            raw_text = (response.text or "").strip()
            if not raw_text:
                return _ContradictionJudgment(relation="unrelated")
            data = json.loads(raw_text)
            rel = str(data.get("relation") or "unrelated").lower()
            if rel not in {"duplicate", "compatible_merge", "contradicts", "unrelated"}:
                rel = "unrelated"
            return _ContradictionJudgment(
                relation=rel,
                merged_content=data.get("merged_content"),
                reason=str(data.get("reason") or ""),
            )
        except Exception:
            return _ContradictionJudgment(
                relation="unrelated",
                reason="Fallback conflict check left records independent.",
            )
