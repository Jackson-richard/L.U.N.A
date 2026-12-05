"""Strongly typed Pydantic schemas for Cognitive Engine endpoints."""

from __future__ import annotations

from typing import Any, Literal

from pydantic import BaseModel, Field

LanguagePreference = Literal["auto", "en", "ta", "tanglish"]


class TaskSnapshotItem(BaseModel):
    """Pruned representation of a local mobile task sent as AI context."""

    id: str = Field(..., min_length=1, max_length=128)
    title: str = Field(..., min_length=1, max_length=240)
    category: str = "general"
    priority: Literal["low", "medium", "high", "critical"] = "medium"
    status: Literal["pending", "completed"] = "pending"
    deadline: str | None = None
    estimated_minutes: int | None = None
    recurrence_rule: str = "none"
    reminder_at: str | None = None
    subtasks_completed: int = 0
    subtasks_total: int = 0
    is_overdue: bool = False


class DailyProgressSnapshot(BaseModel):
    """Daily & weekly productivity snapshot from the mobile Task Engine."""

    completed_today: int = 0
    pending_total: int = 0
    overdue_count: int = 0
    due_today_count: int = 0
    completion_rate: int = 0
    planned_minutes_today: int = 0
    completed_minutes_today: int = 0
    streak_days: int = 0
    weekly_completed_7d: int = 0


class PreferencesSnapshot(BaseModel):
    """User-configured notification and quiet hours preferences."""

    reminders_enabled: bool = True
    deadline_alerts_enabled: bool = True
    deadline_lead_minutes: int = 60
    morning_briefing_enabled: bool = True
    morning_briefing_time: str = "08:00"
    evening_review_enabled: bool = True
    evening_review_time: str = "20:30"
    quiet_hours_enabled: bool = True
    quiet_hours_start: str = "22:00"
    quiet_hours_end: str = "07:00"


class ContextSnapshot(BaseModel):
    """Relevant, pruned context provided by the mobile client per turn."""

    local_iso: str = Field(..., min_length=1, max_length=64)
    timezone: str = Field(default="UTC", max_length=64)
    today_tasks: list[TaskSnapshotItem] = Field(default_factory=list, max_length=25)
    pending_tasks: list[TaskSnapshotItem] = Field(default_factory=list, max_length=25)
    completed_tasks: list[TaskSnapshotItem] = Field(default_factory=list, max_length=15)
    overdue_tasks: list[TaskSnapshotItem] = Field(default_factory=list, max_length=15)
    upcoming_deadlines: list[TaskSnapshotItem] = Field(default_factory=list, max_length=15)
    progress: DailyProgressSnapshot = Field(default_factory=DailyProgressSnapshot)
    preferences: PreferencesSnapshot = Field(default_factory=PreferencesSnapshot)
    memory_context: str | None = Field(default=None, max_length=4000)


class ConversationMessageInput(BaseModel):
    """Bounded conversation turn history item."""

    role: Literal["user", "assistant"]
    text: str = Field(..., min_length=1, max_length=4000)
    timestamp: str | None = None


class ChatRequest(BaseModel):
    """Request payload for POST /api/v1/cognitive/chat."""

    conversation_id: str = Field(..., min_length=1, max_length=128)
    message: str = Field(..., min_length=1, max_length=4000)
    language_preference: LanguagePreference = "auto"
    stream: bool = False
    context: ContextSnapshot
    history: list[ConversationMessageInput] = Field(default_factory=list, max_length=30)
    conversation_summary: str | None = Field(default=None, max_length=2000)


class ValidatedToolCall(BaseModel):
    """Validated client-side tool execution request returned to the mobile app."""

    action_id: str
    tool_name: str
    arguments: dict[str, Any] = Field(default_factory=dict)
    requires_confirmation: bool = False
    confirmation_reason: str | None = None
    confirmation_summary: str | None = None


class ToolExecutionResultInput(BaseModel):
    """Actual Task Engine execution result sent back from mobile."""

    action_id: str = Field(..., min_length=1, max_length=128)
    tool_name: str = Field(..., min_length=1, max_length=64)
    success: bool
    data: dict[str, Any] | list[Any] | None = None
    error: str | None = Field(default=None, max_length=1000)
    user_confirmed: bool = False


class ToolResultRequest(BaseModel):
    """Request payload for POST /api/v1/cognitive/tool-result."""

    conversation_id: str = Field(..., min_length=1, max_length=128)
    turn_id: str = Field(..., min_length=1, max_length=128)
    language_preference: LanguagePreference = "auto"
    context: ContextSnapshot
    history: list[ConversationMessageInput] = Field(default_factory=list, max_length=30)
    conversation_summary: str | None = Field(default=None, max_length=2000)
    results: list[ToolExecutionResultInput] = Field(..., min_length=1, max_length=10)


class CognitiveChatResponse(BaseModel):
    """Unified response for chat and tool-result endpoints."""

    conversation_id: str
    turn_id: str
    status: Literal["completed", "tool_calls_required"]
    reply: str = ""
    tool_calls: list[ValidatedToolCall] = Field(default_factory=list)
    model: str
    finish_reason: str | None = None
    suggested_summary: str | None = None


class CognitiveStatusResponse(BaseModel):
    """Cognitive Engine readiness and capability manifest."""

    status: Literal["ready", "unconfigured"]
    configured: bool
    model: str
    fallback_model: str
    capabilities: list[str]
    tools: list[str]
