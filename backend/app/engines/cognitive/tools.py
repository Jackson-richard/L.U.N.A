"""Validated Gemini function declarations and client-side tool governance."""

from __future__ import annotations

import uuid
from typing import Any, Literal

from google.genai import types
from pydantic import BaseModel, Field, ValidationError, model_validator

from app.api.schemas.cognitive import ContextSnapshot, TaskSnapshotItem, ValidatedToolCall
from app.core.errors import CognitiveInvalidResponseError

SUPPORTED_TOOL_NAMES: tuple[str, ...] = (
    "create_task",
    "update_task",
    "complete_task",
    "reopen_task",
    "delete_task",
    "get_today_tasks",
    "get_pending_tasks",
    "get_overdue_tasks",
    "get_upcoming_deadlines",
    "get_daily_progress",
    "schedule_reminder",
    "snooze_reminder",
    "recommend_next_task",
    "reschedule_task",
)

TaskCategoryLiteral = Literal["general", "work", "personal", "health", "finance", "learning"]
TaskPriorityLiteral = Literal["low", "medium", "high", "critical"]
RecurrenceLiteral = Literal["none", "daily", "weekdays", "weekly", "monthly"]


class CreateTaskArgs(BaseModel):
    title: str = Field(..., min_length=1, max_length=200)
    notes: str | None = Field(default=None, max_length=1000)
    category: TaskCategoryLiteral = "general"
    priority: TaskPriorityLiteral = "medium"
    deadline: str | None = Field(default=None, max_length=64)
    estimated_minutes: int | None = Field(default=None, ge=1, le=1440)
    recurrence_rule: RecurrenceLiteral = "none"
    reminder_at: str | None = Field(default=None, max_length=64)
    subtasks: list[str] = Field(default_factory=list, max_length=15)


class TaskLookupArgs(BaseModel):
    task_id: str | None = Field(default=None, max_length=128)
    task_title: str | None = Field(default=None, max_length=240)

    @model_validator(mode="after")
    def require_identifier(self) -> TaskLookupArgs:
        if not (self.task_id or self.task_title):
            raise ValueError("Either task_id or task_title must be provided.")
        return self


class UpdateTaskArgs(TaskLookupArgs):
    title: str | None = Field(default=None, min_length=1, max_length=200)
    notes: str | None = Field(default=None, max_length=1000)
    category: TaskCategoryLiteral | None = None
    priority: TaskPriorityLiteral | None = None
    deadline: str | None = Field(default=None, max_length=64)
    estimated_minutes: int | None = Field(default=None, ge=1, le=1440)
    recurrence_rule: RecurrenceLiteral | None = None
    reminder_at: str | None = Field(default=None, max_length=64)


class DeleteTaskArgs(TaskLookupArgs):
    bulk_scope: bool = False


class GetPendingTasksArgs(BaseModel):
    category: TaskCategoryLiteral | None = None
    priority: TaskPriorityLiteral | None = None


class GetUpcomingDeadlinesArgs(BaseModel):
    within_hours: int = Field(default=48, ge=1, le=720)


class ScheduleReminderArgs(TaskLookupArgs):
    reminder_at: str = Field(..., min_length=4, max_length=64)


class SnoozeReminderArgs(TaskLookupArgs):
    minutes: int = Field(default=15, ge=1, le=1440)


class RecommendNextTaskArgs(BaseModel):
    available_minutes: int | None = Field(default=None, ge=5, le=720)


class RescheduleTaskArgs(TaskLookupArgs):
    new_deadline: str = Field(..., min_length=4, max_length=64)
    new_reminder_at: str | None = Field(default=None, max_length=64)
    user_authorized: bool = False


class EmptyArgs(BaseModel):
    pass


_ARG_VALIDATORS: dict[str, type[BaseModel]] = {
    "create_task": CreateTaskArgs,
    "update_task": UpdateTaskArgs,
    "complete_task": TaskLookupArgs,
    "reopen_task": TaskLookupArgs,
    "delete_task": DeleteTaskArgs,
    "get_today_tasks": EmptyArgs,
    "get_pending_tasks": GetPendingTasksArgs,
    "get_overdue_tasks": EmptyArgs,
    "get_upcoming_deadlines": GetUpcomingDeadlinesArgs,
    "get_daily_progress": EmptyArgs,
    "schedule_reminder": ScheduleReminderArgs,
    "snooze_reminder": SnoozeReminderArgs,
    "recommend_next_task": RecommendNextTaskArgs,
    "reschedule_task": RescheduleTaskArgs,
}


def build_gemini_tools() -> list[types.Tool]:
    """Return all 14 validated function declarations for Gemini."""
    declarations = [
        types.FunctionDeclaration(
            name="create_task",
            description="Create a new task in the user's local SQLite task database.",
            parameters_json_schema={
                "type": "object",
                "properties": {
                    "title": {"type": "string", "description": "Short task title."},
                    "notes": {"type": "string", "description": "Optional notes."},
                    "category": {
                        "type": "string",
                        "enum": ["general", "work", "personal", "health", "finance", "learning"],
                    },
                    "priority": {"type": "string", "enum": ["low", "medium", "high", "critical"]},
                    "deadline": {"type": "string", "description": "ISO 8601 local/UTC timestamp."},
                    "estimated_minutes": {"type": "integer", "description": "Duration in minutes."},
                    "recurrence_rule": {
                        "type": "string",
                        "enum": ["none", "daily", "weekdays", "weekly", "monthly"],
                    },
                    "reminder_at": {
                        "type": "string",
                        "description": "ISO 8601 reminder timestamp.",
                    },
                    "subtasks": {
                        "type": "array",
                        "items": {"type": "string"},
                        "description": "Optional subtask titles.",
                    },
                },
                "required": ["title"],
            },
        ),
        types.FunctionDeclaration(
            name="update_task",
            description="Update fields of an existing local task.",
            parameters_json_schema={
                "type": "object",
                "properties": {
                    "task_id": {"type": "string"},
                    "task_title": {"type": "string"},
                    "title": {"type": "string"},
                    "notes": {"type": "string"},
                    "category": {
                        "type": "string",
                        "enum": ["general", "work", "personal", "health", "finance", "learning"],
                    },
                    "priority": {"type": "string", "enum": ["low", "medium", "high", "critical"]},
                    "deadline": {"type": "string"},
                    "estimated_minutes": {"type": "integer"},
                    "recurrence_rule": {
                        "type": "string",
                        "enum": ["none", "daily", "weekdays", "weekly", "monthly"],
                    },
                    "reminder_at": {"type": "string"},
                },
            },
        ),
        types.FunctionDeclaration(
            name="complete_task",
            description="Mark a pending task as completed.",
            parameters_json_schema={
                "type": "object",
                "properties": {
                    "task_id": {"type": "string"},
                    "task_title": {"type": "string"},
                },
            },
        ),
        types.FunctionDeclaration(
            name="reopen_task",
            description="Reopen a previously completed task back to pending.",
            parameters_json_schema={
                "type": "object",
                "properties": {
                    "task_id": {"type": "string"},
                    "task_title": {"type": "string"},
                },
            },
        ),
        types.FunctionDeclaration(
            name="delete_task",
            description="Permanently delete a task from local SQLite (requires user confirmation).",
            parameters_json_schema={
                "type": "object",
                "properties": {
                    "task_id": {"type": "string"},
                    "task_title": {"type": "string"},
                    "bulk_scope": {"type": "boolean"},
                },
            },
        ),
        types.FunctionDeclaration(
            name="get_today_tasks",
            description="Retrieve tasks due today or completed today from the mobile database.",
            parameters_json_schema={"type": "object", "properties": {}},
        ),
        types.FunctionDeclaration(
            name="get_pending_tasks",
            description="Retrieve pending tasks, optionally filtered by category or priority.",
            parameters_json_schema={
                "type": "object",
                "properties": {
                    "category": {
                        "type": "string",
                        "enum": ["general", "work", "personal", "health", "finance", "learning"],
                    },
                    "priority": {"type": "string", "enum": ["low", "medium", "high", "critical"]},
                },
            },
        ),
        types.FunctionDeclaration(
            name="get_overdue_tasks",
            description="Retrieve all pending tasks whose deadlines have passed.",
            parameters_json_schema={"type": "object", "properties": {}},
        ),
        types.FunctionDeclaration(
            name="get_upcoming_deadlines",
            description="Retrieve pending tasks with upcoming deadlines within N hours.",
            parameters_json_schema={
                "type": "object",
                "properties": {
                    "within_hours": {
                        "type": "integer",
                        "description": "Lookahead hours (default 48).",
                    }
                },
            },
        ),
        types.FunctionDeclaration(
            name="get_daily_progress",
            description="Retrieve daily and weekly productivity analytics from local SQLite.",
            parameters_json_schema={"type": "object", "properties": {}},
        ),
        types.FunctionDeclaration(
            name="schedule_reminder",
            description="Schedule a persistent reminder notification for a task.",
            parameters_json_schema={
                "type": "object",
                "properties": {
                    "task_id": {"type": "string"},
                    "task_title": {"type": "string"},
                    "reminder_at": {"type": "string", "description": "ISO 8601 timestamp."},
                },
                "required": ["reminder_at"],
            },
        ),
        types.FunctionDeclaration(
            name="snooze_reminder",
            description="Snooze a task's reminder by a number of minutes.",
            parameters_json_schema={
                "type": "object",
                "properties": {
                    "task_id": {"type": "string"},
                    "task_title": {"type": "string"},
                    "minutes": {"type": "integer", "description": "Minutes to snooze (e.g. 15)."},
                },
                "required": ["minutes"],
            },
        ),
        types.FunctionDeclaration(
            name="recommend_next_task",
            description=(
                "Recommend the highest-value next task based on deadlines, priority, and duration."
            ),
            parameters_json_schema={
                "type": "object",
                "properties": {
                    "available_minutes": {"type": "integer"},
                },
            },
        ),
        types.FunctionDeclaration(
            name="reschedule_task",
            description=(
                "Propose or execute rescheduling a task's deadline. Set user_authorized=true ONLY "
                "if the user explicitly asked for that new deadline."
            ),
            parameters_json_schema={
                "type": "object",
                "properties": {
                    "task_id": {"type": "string"},
                    "task_title": {"type": "string"},
                    "new_deadline": {
                        "type": "string",
                        "description": "ISO 8601 deadline timestamp.",
                    },
                    "new_reminder_at": {"type": "string"},
                    "user_authorized": {"type": "boolean"},
                },
                "required": ["new_deadline"],
            },
        ),
    ]
    return [types.Tool(function_declarations=declarations)]


def _find_matching_tasks(
    context: ContextSnapshot,
    task_id: str | None,
    task_title: str | None,
) -> list[TaskSnapshotItem]:
    pool: dict[str, TaskSnapshotItem] = {}
    for t in (
        context.overdue_tasks
        + context.today_tasks
        + context.pending_tasks
        + context.upcoming_deadlines
        + context.completed_tasks
    ):
        pool[t.id] = t

    if task_id and task_id in pool:
        return [pool[task_id]]
    if not task_title:
        return []
    needle = task_title.strip().lower()
    exact = [t for t in pool.values() if t.title.strip().lower() == needle]
    if exact:
        return exact
    return [t for t in pool.values() if needle in t.title.strip().lower()]


def validate_tool_call(
    tool_name: str,
    raw_args: dict[str, Any] | None,
    context: ContextSnapshot,
) -> ValidatedToolCall:
    """Validate Gemini's requested tool call and determine confirmation requirements."""
    if tool_name not in _ARG_VALIDATORS:
        raise CognitiveInvalidResponseError(f"Model requested unsupported tool '{tool_name}'.")

    validator = _ARG_VALIDATORS[tool_name]
    try:
        parsed = validator.model_validate(raw_args or {})
    except ValidationError as exc:
        raise CognitiveInvalidResponseError(
            f"Model provided invalid arguments for tool '{tool_name}'."
        ) from exc

    cleaned_args = parsed.model_dump(exclude_none=True)
    action_id = f"act-{uuid.uuid4().hex[:16]}"
    requires_confirmation = False
    confirmation_reason: str | None = None
    confirmation_summary: str | None = None

    task_id = cleaned_args.get("task_id")
    task_title = cleaned_args.get("task_title")
    matches = _find_matching_tasks(context, task_id, task_title) if (task_id or task_title) else []

    if tool_name == "delete_task":
        requires_confirmation = True
        target_label = matches[0].title if len(matches) == 1 else (task_title or task_id or "task")
        confirmation_reason = "destructive_action"
        confirmation_summary = f'Delete "{target_label}" permanently?'
    elif tool_name == "reschedule_task":
        if len(matches) > 1:
            requires_confirmation = True
            confirmation_reason = "ambiguous_task_match"
            titles = ", ".join(f'"{m.title}"' for m in matches[:3])
            confirmation_summary = f"Multiple tasks matched ({titles}). Confirm target task?"
        elif not cleaned_args.get("user_authorized", False):
            requires_confirmation = True
            target_label = (
                matches[0].title if len(matches) == 1 else (task_title or task_id or "task")
            )
            confirmation_reason = "reschedule_authorization"
            confirmation_summary = (
                f'Reschedule "{target_label}" to {cleaned_args.get("new_deadline")}?'
            )
    elif tool_name in {
        "update_task",
        "complete_task",
        "reopen_task",
        "schedule_reminder",
        "snooze_reminder",
    }:
        if len(matches) > 1:
            requires_confirmation = True
            confirmation_reason = "ambiguous_task_match"
            titles = ", ".join(f'"{m.title}"' for m in matches[:3])
            confirmation_summary = f"Multiple tasks matched ({titles}). Confirm target action?"

    return ValidatedToolCall(
        action_id=action_id,
        tool_name=tool_name,
        arguments=cleaned_args,
        requires_confirmation=requires_confirmation,
        confirmation_reason=confirmation_reason,
        confirmation_summary=confirmation_summary,
    )
