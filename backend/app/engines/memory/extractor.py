"""Structured Gemini extraction pipeline turning interactions into durable memories."""

from __future__ import annotations

import asyncio
import json

from google import genai
from google.genai import types
from pydantic import BaseModel, Field

from app.core.config import Settings
from app.engines.memory.classifier import MemoryClassifier
from app.engines.memory.models import (
    ExtractedMemoryCandidate,
    MemoryCategory,
    MemoryPreferencesRecord,
    MemorySourceType,
)
from app.engines.memory.privacy import MemoryPrivacyManager

_EXTRACTION_SYSTEM_PROMPT = """
You extract DURABLE, meaningful long-term memories about a user for L.U.N.A.

Categories (strictly choose one):
- PREFERENCE: Likes, dislikes, communication tone, preferred times/schedules, language choice.
- GOAL: Long-term ambitions, learning goals, career or fitness milestones.
- PROCEDURAL: Recurring routines, habits, study/work workflows.
- INSTRUCTION: Explicit rules about how L.U.N.A. should behave, format replies, or treat tasks.
- RELATIONSHIP: Important people (family, mentor, manager, teammates) and their context.
- SEMANTIC: Stable personal facts (location, role, university, ongoing project context).
- EPISODIC: Meaningful life events, achievements, or milestones worth remembering later.

STRICT EXCLUSIONS:
- NEVER store passwords, PINs, OTPs, bank/card numbers, API keys, tokens, or secrets.
- NEVER store transient chit-chat ("ok", "hi", "thanks", "yes") or one-off task commands
  already tracked in a task list ("mark buy milk done", "remind me in 10 minutes").
- Only output facts strongly supported by the conversation with honest confidence (0.6-1.0)
  and importance (0.2-1.0).
- Return an empty list if nothing warrants long-term retention.
""".strip()


class _GeminiMemoryItem(BaseModel):
    category: MemoryCategory
    title: str = Field(..., min_length=1, max_length=120)
    content: str = Field(..., min_length=4, max_length=600)
    tags: list[str] = Field(default_factory=list, max_length=6)
    importance: float = Field(default=0.6, ge=0.0, le=1.0)
    confidence: float = Field(default=0.8, ge=0.0, le=1.0)


class _GeminiExtractionPayload(BaseModel):
    memories: list[_GeminiMemoryItem] = Field(default_factory=list, max_length=5)


class MemoryExtractor:
    """Extracts structured memory candidates using Gemini and privacy validation."""

    def __init__(
        self,
        settings: Settings,
        *,
        client: genai.Client | None = None,
        classifier: MemoryClassifier | None = None,
        privacy_manager: MemoryPrivacyManager | None = None,
    ) -> None:
        self.settings = settings
        self._client = client
        self.classifier = classifier or MemoryClassifier()
        self.privacy = privacy_manager or MemoryPrivacyManager()

    async def extract_from_interaction(
        self,
        *,
        user_text: str,
        assistant_text: str | None = None,
        conversation_id: str | None = None,
        source_type: MemorySourceType = "conversation",
        prefs: MemoryPreferencesRecord | None = None,
    ) -> tuple[list[ExtractedMemoryCandidate], list[str]]:
        """Extract candidate memories, returning (approved_candidates, skipped_reasons)."""
        skipped: list[str] = []
        cleaned_user = user_text.strip()
        if self.classifier.is_low_value_utterance(cleaned_user):
            return [], ["low_value_utterance"]

        if prefs is not None:
            if not prefs.memory_enabled:
                return [], ["memory_disabled"]
            if prefs.explicit_only_mode or not prefs.auto_extract_enabled:
                if source_type != "explicit":
                    return [], ["auto_extract_disabled"]

        api_key = (self.settings.gemini_api_key or "").strip()
        if not api_key and self._client is None:
            return self._fallback_rule_extract(
                cleaned_user, conversation_id, source_type, prefs, skipped
            )

        client = self._client or genai.Client(api_key=api_key)
        prompt = f"User message:\n{cleaned_user}\n"
        if assistant_text and assistant_text.strip():
            prompt += f"\nAssistant response context:\n{assistant_text.strip()[:1200]}\n"

        try:
            response = await asyncio.wait_for(
                client.aio.models.generate_content(
                    model=self.settings.gemini_model,
                    contents=prompt,
                    config=types.GenerateContentConfig(
                        system_instruction=_EXTRACTION_SYSTEM_PROMPT,
                        temperature=0.1,
                        response_mime_type="application/json",
                        response_schema=_GeminiExtractionPayload,
                    ),
                ),
                timeout=min(15.0, self.settings.gemini_timeout_seconds),
            )
            raw = (response.text or "").strip()
            if not raw:
                return [], skipped
            parsed = json.loads(raw)
            items = parsed.get("memories") if isinstance(parsed, dict) else []
        except Exception:
            return self._fallback_rule_extract(
                cleaned_user, conversation_id, source_type, prefs, skipped
            )

        approved: list[ExtractedMemoryCandidate] = []
        for item in items[:5]:
            if not isinstance(item, dict):
                continue
            content = str(item.get("content") or "").strip()
            if len(content) < 6:
                continue
            category = self.classifier.normalize_category(str(item.get("category") or ""))
            title = self.classifier.build_title(content, item.get("title"))
            tags = self.classifier.sanitize_tags(item.get("tags") or [])
            confidence = float(item.get("confidence", 0.8))
            importance = float(item.get("importance", 0.6))

            if confidence < 0.55:
                skipped.append("low_confidence_candidate")
                continue

            if prefs is not None and category in prefs.excluded_categories:
                skipped.append(f"excluded_category:{category}")
                continue

            inspection = self.privacy.inspect_text(
                f"{title}\n{content}",
                require_sensitive_confirmation=(
                    prefs.require_sensitive_confirmation if prefs else True
                ),
                explicit_confirmed=False,
            )
            if not inspection.allowed:
                reason = (
                    "credential_blocked"
                    if inspection.is_credential
                    else "sensitive_requires_confirm"
                )
                skipped.append(reason)
                continue

            approved.append(
                ExtractedMemoryCandidate(
                    category=category,
                    title=title,
                    content=content,
                    tags=tags,
                    importance=max(0.0, min(1.0, importance)),
                    confidence=max(0.0, min(1.0, confidence)),
                    pinned=(category == "INSTRUCTION" and importance >= 0.8),
                    source_type=source_type,
                    source_conversation_id=conversation_id,
                    source_excerpt=self.privacy.sanitize_excerpt(cleaned_user),
                )
            )
        return approved, skipped

    def _fallback_rule_extract(
        self,
        user_text: str,
        conversation_id: str | None,
        source_type: MemorySourceType,
        prefs: MemoryPreferencesRecord | None,
        skipped: list[str],
    ) -> tuple[list[ExtractedMemoryCandidate], list[str]]:
        """Conservative deterministic fallback when Gemini extraction is unavailable."""
        lower = user_text.lower()
        explicit_markers = (
            "remember that",
            "my name is",
            "i prefer ",
            "always ",
            "never ",
            "my goal is",
        )
        if not any(m in lower for m in explicit_markers):
            skipped.append("no_durable_pattern_offline")
            return [], skipped

        category = self.classifier.infer_category(user_text)
        if prefs is not None and category in prefs.excluded_categories:
            skipped.append(f"excluded_category:{category}")
            return [], skipped

        inspection = self.privacy.inspect_text(
            user_text,
            require_sensitive_confirmation=prefs.require_sensitive_confirmation if prefs else True,
            explicit_confirmed=False,
        )
        if not inspection.allowed:
            skipped.append("privacy_blocked")
            return [], skipped

        candidate = ExtractedMemoryCandidate(
            category=category,
            title=self.classifier.build_title(user_text),
            content=user_text[:600],
            tags=[category.lower()],
            importance=0.7 if category in {"INSTRUCTION", "PREFERENCE", "GOAL"} else 0.55,
            confidence=0.75,
            pinned=category == "INSTRUCTION",
            source_type=source_type,
            source_conversation_id=conversation_id,
            source_excerpt=self.privacy.sanitize_excerpt(user_text),
        )
        return [candidate], skipped
