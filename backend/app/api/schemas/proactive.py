"""Strongly typed Pydantic schemas for Proactive Engine composition endpoints."""

from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, Field

from app.api.schemas.cognitive import ContextSnapshot, LanguagePreference

ProactiveEventTypeLiteral = Literal[
    "DAILY_BRIEFING_DUE",
    "DAILY_REVIEW_DUE",
    "DEADLINE_APPROACHING",
    "TASK_OVERDUE",
    "MULTIPLE_TASKS_OVERDUE",
    "ALL_DAILY_TASKS_COMPLETED",
    "USER_ACTIVE_LATE",
    "FOLLOW_UP_DUE",
]

PersonalityIntensityLiteral = Literal["subtle", "balanced", "engaged"]


class ProactiveComposeRequest(BaseModel):
    """Compact event + observed-context snapshot used to generate a proactive spoken turn."""

    event_type: ProactiveEventTypeLiteral
    priority: Literal["LOW", "NORMAL", "HIGH", "CRITICAL"] = "NORMAL"
    language_preference: LanguagePreference = "auto"
    personality_intensity: PersonalityIntensityLiteral = "balanced"
    reason: str = Field(..., min_length=1, max_length=300)
    context: ContextSnapshot
    focus_task_title: str | None = Field(default=None, max_length=240)
    unfinished_prior_titles: list[str] = Field(default_factory=list, max_length=8)


class ProactiveComposeResponse(BaseModel):
    """Generated proactive companion message ready for speech synthesis or notification."""

    event_type: ProactiveEventTypeLiteral
    message: str
    model: str
    used_ai: bool = True


class ProactiveStatusResponse(BaseModel):
    """Proactive Engine readiness and AI composition capability summary."""

    status: Literal["ready", "local_fallback"]
    ai_configured: bool
    model: str
    fallback_model: str
    supported_events: list[str]
