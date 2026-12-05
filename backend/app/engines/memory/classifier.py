"""Deterministic memory categorization, normalization, and low-value turn filtering."""

from __future__ import annotations

import re

from app.engines.memory.models import ALL_MEMORY_CATEGORIES, MemoryCategory

_TRIVIAL_TURN_PATTERNS: tuple[re.Pattern[str], ...] = (
    re.compile(
        r"^(?:hi|hello|hey|ok|okay|thanks|thank you|cool|nice|got it|bye|yes|no)[!. ]*$",
        re.I,
    ),
    re.compile(r"^(?:good\s+(?:morning|afternoon|evening|night)|gm|gn)[!. ]*$", re.I),
)

_EPHEMERAL_TASK_CHITCHAT = re.compile(
    r"^(?:show|list|what are|mark|complete|finish|delete)\s+"
    r"(?:all\s+)?(?:my\s+)?(?:[a-z]+\s+){0,2}(?:tasks?|reminders?)\b",
    re.I,
)


class MemoryClassifier:
    """Classifies user statements into canonical categories and filters noise."""

    @staticmethod
    def is_low_value_utterance(text: str) -> bool:
        """Return True for conversational filler or pure transient commands."""
        stripped = text.strip()
        if len(stripped) < 8:
            return True
        for pat in _TRIVIAL_TURN_PATTERNS:
            if pat.match(stripped):
                return True
        if _EPHEMERAL_TASK_CHITCHAT.match(stripped) and "prefer" not in stripped.lower():
            return True
        return False

    @staticmethod
    def normalize_category(raw: str | None) -> MemoryCategory:
        if raw:
            upper = raw.strip().upper()
            if upper in ALL_MEMORY_CATEGORIES:
                return upper  # type: ignore[return-value]
            aliases: dict[str, MemoryCategory] = {
                "PREFERENCES": "PREFERENCE",
                "PERSONAL_PREFERENCE": "PREFERENCE",
                "GOALS": "GOAL",
                "HABIT": "PROCEDURAL",
                "HABITS": "PROCEDURAL",
                "ROUTINE": "PROCEDURAL",
                "IMPORTANT_INFO": "SEMANTIC",
                "FACT": "SEMANTIC",
                "CONVERSATION_MEMORIES": "EPISODIC",
                "EVENT": "EPISODIC",
                "RULE": "INSTRUCTION",
                "CONTACT": "RELATIONSHIP",
                "PERSON": "RELATIONSHIP",
            }
            if upper in aliases:
                return aliases[upper]
        return "SEMANTIC"

    def infer_category(self, text: str) -> MemoryCategory:
        """Heuristic classifier when explicit category is omitted or Gemini is offline."""
        lower = text.lower()
        if any(
            k in lower
            for k in (
                "always ",
                "never ",
                "don't ",
                "do not ",
                "remind me to always",
                "speak in ",
                "respond in ",
                "call me ",
            )
        ):
            return "INSTRUCTION"
        if any(
            k in lower
            for k in (
                "i prefer",
                "i like",
                "i dislike",
                "i hate",
                "favorite",
                "quiet hours",
                "my preferred",
            )
        ):
            return "PREFERENCE"
        if any(
            k in lower
            for k in ("my goal", "aiming to", "want to achieve", "working toward", "milestone")
        ):
            return "GOAL"
        if any(
            k in lower
            for k in (
                "usually",
                "every morning",
                "every evening",
                "my routine",
                "habit",
                "workflow",
            )
        ):
            return "PROCEDURAL"
        if any(
            k in lower
            for k in (
                "my sister",
                "my brother",
                "my wife",
                "my husband",
                "my manager",
                "my friend",
                "colleague",
                "mentor",
            )
        ):
            return "RELATIONSHIP"
        if any(
            k in lower
            for k in ("yesterday", "last week", "earlier today", "we discussed", "happened")
        ):
            return "EPISODIC"
        return "SEMANTIC"

    @staticmethod
    def sanitize_tags(tags: list[str] | None) -> list[str]:
        seen: set[str] = set()
        cleaned: list[str] = []
        for tag in tags or []:
            norm = re.sub(r"[^a-z0-9_-]+", "_", tag.strip().lower()).strip("_")
            if norm and norm not in seen:
                seen.add(norm)
                cleaned.append(norm[:32])
            if len(cleaned) >= 10:
                break
        return cleaned

    @staticmethod
    def build_title(content: str, title: str | None = None) -> str:
        if title and title.strip():
            return re.sub(r"\s+", " ", title.strip())[:120]
        first_sentence = re.split(r"[.!?\n]", content.strip(), maxsplit=1)[0].strip()
        if not first_sentence:
            return "Personal Memory"
        if len(first_sentence) <= 72:
            return first_sentence
        return first_sentence[:69].rstrip() + "..."
