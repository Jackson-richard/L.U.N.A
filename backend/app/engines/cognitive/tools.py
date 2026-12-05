"""Validated Gemini function declarations and client-side tool governance."""

from __future__ import annotations

import uuid
from typing import Any, Literal

from google.genai import types
from pydantic import BaseModel, Field, ValidationError, model_validator

from app.api.schemas.cognitive import ContextSnapshot, TaskSnapshotItem, ValidatedToolCall
from app.core.errors import CognitiveInvalidResponseError
from app.engines.memory.privacy import MemoryPrivacyManager

_MEMORY_PRIVACY = MemoryPrivacyManager()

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
    "remember_information",
    "recall_memory",
    "search_memories",
    "update_memory",
    "forget_memory",
    "list_memories",
    "create_workflow",
    "preview_workflow",
    "approve_workflow",
    "start_workflow",
    "pause_workflow",
    "resume_workflow",
    "cancel_workflow",
    "get_workflow_progress",
    "list_workflows",
    "suggest_workflow_adjustment",
)

TaskCategoryLiteral = Literal["general", "work", "personal", "health", "finance", "learning"]
TaskPriorityLiteral = Literal["low", "medium", "high", "critical"]
RecurrenceLiteral = Literal["none", "daily", "weekdays", "weekly", "monthly"]
MemoryCategoryLiteral = Literal[
    "EPISODIC",
    "SEMANTIC",
    "PREFERENCE",
    "PROCEDURAL",
    "GOAL",
    "INSTRUCTION",
    "RELATIONSHIP",
]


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


class RememberInformationArgs(BaseModel):
    content: str = Field(..., min_length=3, max_length=2000)
    category: MemoryCategoryLiteral | None = None
    title: str | None = Field(default=None, max_length=160)
    tags: list[str] = Field(default_factory=list, max_length=8)
    pinned: bool = False
    importance: float = Field(default=0.75, ge=0.0, le=1.0)


class RecallMemoryArgs(BaseModel):
    query: str = Field(..., min_length=1, max_length=400)
    category: MemoryCategoryLiteral | None = None
    limit: int = Field(default=5, ge=1, le=20)


class SearchMemoriesToolArgs(BaseModel):
    query: str = Field(..., min_length=1, max_length=400)
    categories: list[MemoryCategoryLiteral] | None = None
    limit: int = Field(default=8, ge=1, le=25)


class UpdateMemoryToolArgs(BaseModel):
    memory_id: str | None = Field(default=None, max_length=128)
    target_query: str | None = Field(default=None, max_length=240)
    title: str | None = Field(default=None, max_length=160)
    content: str | None = Field(default=None, max_length=2000)
    category: MemoryCategoryLiteral | None = None
    pinned: bool | None = None
    importance: float | None = Field(default=None, ge=0.0, le=1.0)

    @model_validator(mode="after")
    def require_target(self) -> UpdateMemoryToolArgs:
        if not (self.memory_id or self.target_query):
            raise ValueError("Either memory_id or target_query is required.")
        return self


class ForgetMemoryArgs(BaseModel):
    memory_id: str | None = Field(default=None, max_length=128)
    target_query: str | None = Field(default=None, max_length=240)
    delete_all: bool = False

    @model_validator(mode="after")
    def require_scope(self) -> ForgetMemoryArgs:
        if not (self.delete_all or self.memory_id or self.target_query):
            raise ValueError("Provide memory_id, target_query, or delete_all=true.")
        return self


class ListMemoriesToolArgs(BaseModel):
    category: MemoryCategoryLiteral | None = None
    pinned_only: bool = False
    limit: int = Field(default=15, ge=1, le=40)


class CreateWorkflowToolArgs(BaseModel):
    objective: str = Field(..., min_length=3, max_length=2000)
    category: str | None = Field(default=None, max_length=64)
    priority: TaskPriorityLiteral = "medium"
    auto_start: bool = False


class WorkflowIdOrTitleArgs(BaseModel):
    workflow_id: str | None = Field(default=None, max_length=128)
    workflow_title: str | None = Field(default=None, max_length=200)

    @model_validator(mode="after")
    def require_ref(self) -> WorkflowIdOrTitleArgs:
        if not (self.workflow_id or self.workflow_title):
            raise ValueError("Provide workflow_id or workflow_title.")
        return self


class ApproveWorkflowToolArgs(WorkflowIdOrTitleArgs):
    decision: Literal["approve", "reject"] = "approve"


class ListWorkflowsToolArgs(BaseModel):
    status: str | None = Field(default=None, max_length=32)
    limit: int = Field(default=10, ge=1, le=30)


class OptionalWorkflowArgs(BaseModel):
    workflow_id: str | None = Field(default=None, max_length=128)
    workflow_title: str | None = Field(default=None, max_length=200)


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
    "remember_information": RememberInformationArgs,
    "recall_memory": RecallMemoryArgs,
    "search_memories": SearchMemoriesToolArgs,
    "update_memory": UpdateMemoryToolArgs,
    "forget_memory": ForgetMemoryArgs,
    "list_memories": ListMemoriesToolArgs,
    "create_workflow": CreateWorkflowToolArgs,
    "preview_workflow": WorkflowIdOrTitleArgs,
    "approve_workflow": ApproveWorkflowToolArgs,
    "start_workflow": WorkflowIdOrTitleArgs,
    "pause_workflow": WorkflowIdOrTitleArgs,
    "resume_workflow": WorkflowIdOrTitleArgs,
    "cancel_workflow": WorkflowIdOrTitleArgs,
    "get_workflow_progress": OptionalWorkflowArgs,
    "list_workflows": ListWorkflowsToolArgs,
    "suggest_workflow_adjustment": OptionalWorkflowArgs,
}


def build_gemini_tools() -> list[types.Tool]:
    """Return all 30 validated function declarations for Gemini."""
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
        types.FunctionDeclaration(
            name="remember_information",
            description=(
                "Store an explicit preference, instruction, goal, fact, or routine "
                "in long-term memory (never store secrets or passwords)."
            ),
            parameters_json_schema={
                "type": "object",
                "properties": {
                    "content": {
                        "type": "string",
                        "description": "Clear, durable memory statement.",
                    },
                    "category": {
                        "type": "string",
                        "enum": [
                            "EPISODIC",
                            "SEMANTIC",
                            "PREFERENCE",
                            "PROCEDURAL",
                            "GOAL",
                            "INSTRUCTION",
                            "RELATIONSHIP",
                        ],
                    },
                    "title": {"type": "string"},
                    "tags": {"type": "array", "items": {"type": "string"}},
                    "pinned": {"type": "boolean"},
                    "importance": {"type": "number"},
                },
                "required": ["content"],
            },
        ),
        types.FunctionDeclaration(
            name="recall_memory",
            description=(
                "Retrieve relevant personal memories matching a topic or question."
            ),
            parameters_json_schema={
                "type": "object",
                "properties": {
                    "query": {"type": "string"},
                    "category": {
                        "type": "string",
                        "enum": [
                            "EPISODIC",
                            "SEMANTIC",
                            "PREFERENCE",
                            "PROCEDURAL",
                            "GOAL",
                            "INSTRUCTION",
                            "RELATIONSHIP",
                        ],
                    },
                    "limit": {"type": "integer"},
                },
                "required": ["query"],
            },
        ),
        types.FunctionDeclaration(
            name="search_memories",
            description="Search across multiple memory categories semantically.",
            parameters_json_schema={
                "type": "object",
                "properties": {
                    "query": {"type": "string"},
                    "categories": {
                        "type": "array",
                        "items": {
                            "type": "string",
                            "enum": [
                                "EPISODIC",
                                "SEMANTIC",
                                "PREFERENCE",
                                "PROCEDURAL",
                                "GOAL",
                                "INSTRUCTION",
                                "RELATIONSHIP",
                            ],
                        },
                    },
                    "limit": {"type": "integer"},
                },
                "required": ["query"],
            },
        ),
        types.FunctionDeclaration(
            name="update_memory",
            description="Update or pin an existing long-term memory entry.",
            parameters_json_schema={
                "type": "object",
                "properties": {
                    "memory_id": {"type": "string"},
                    "target_query": {"type": "string"},
                    "title": {"type": "string"},
                    "content": {"type": "string"},
                    "category": {
                        "type": "string",
                        "enum": [
                            "EPISODIC",
                            "SEMANTIC",
                            "PREFERENCE",
                            "PROCEDURAL",
                            "GOAL",
                            "INSTRUCTION",
                            "RELATIONSHIP",
                        ],
                    },
                    "pinned": {"type": "boolean"},
                    "importance": {"type": "number"},
                },
            },
        ),
        types.FunctionDeclaration(
            name="forget_memory",
            description=(
                "Delete a stored long-term memory (or all memories when delete_all=true). "
                "Always requires user confirmation."
            ),
            parameters_json_schema={
                "type": "object",
                "properties": {
                    "memory_id": {"type": "string"},
                    "target_query": {"type": "string"},
                    "delete_all": {"type": "boolean"},
                },
            },
        ),
        types.FunctionDeclaration(
            name="list_memories",
            description="List stored long-term memories filtered by category or pinned flag.",
            parameters_json_schema={
                "type": "object",
                "properties": {
                    "category": {
                        "type": "string",
                        "enum": [
                            "EPISODIC",
                            "SEMANTIC",
                            "PREFERENCE",
                            "PROCEDURAL",
                            "GOAL",
                            "INSTRUCTION",
                            "RELATIONSHIP",
                        ],
                    },
                    "pinned_only": {"type": "boolean"},
                    "limit": {"type": "integer"},
                },
            },
        ),
        types.FunctionDeclaration(
            name="create_workflow",
            description=(
                "Plan and save a multi-step goal workflow (study schedule, roadmap, "
                "interview prep, routine, review) in local SQLite."
            ),
            parameters_json_schema={
                "type": "object",
                "properties": {
                    "objective": {"type": "string", "description": "User's workflow goal."},
                    "category": {"type": "string"},
                    "priority": {"type": "string", "enum": ["low", "medium", "high", "critical"]},
                    "auto_start": {"type": "boolean"},
                },
                "required": ["objective"],
            },
        ),
        types.FunctionDeclaration(
            name="preview_workflow",
            description="Return the execution steps, dependencies, and approval preview.",
            parameters_json_schema={
                "type": "object",
                "properties": {
                    "workflow_id": {"type": "string"},
                    "workflow_title": {"type": "string"},
                },
            },
        ),
        types.FunctionDeclaration(
            name="approve_workflow",
            description="Approve or reject a workflow awaiting user approval.",
            parameters_json_schema={
                "type": "object",
                "properties": {
                    "workflow_id": {"type": "string"},
                    "workflow_title": {"type": "string"},
                    "decision": {"type": "string", "enum": ["approve", "reject"]},
                },
            },
        ),
        types.FunctionDeclaration(
            name="start_workflow",
            description="Start executing an approved/ready workflow.",
            parameters_json_schema={
                "type": "object",
                "properties": {
                    "workflow_id": {"type": "string"},
                    "workflow_title": {"type": "string"},
                },
            },
        ),
        types.FunctionDeclaration(
            name="pause_workflow",
            description="Pause a currently active or running workflow safely.",
            parameters_json_schema={
                "type": "object",
                "properties": {
                    "workflow_id": {"type": "string"},
                    "workflow_title": {"type": "string"},
                },
            },
        ),
        types.FunctionDeclaration(
            name="resume_workflow",
            description="Resume a paused workflow from its last checkpoint.",
            parameters_json_schema={
                "type": "object",
                "properties": {
                    "workflow_id": {"type": "string"},
                    "workflow_title": {"type": "string"},
                },
            },
        ),
        types.FunctionDeclaration(
            name="cancel_workflow",
            description="Cancel a workflow permanently (requires user confirmation).",
            parameters_json_schema={
                "type": "object",
                "properties": {
                    "workflow_id": {"type": "string"},
                    "workflow_title": {"type": "string"},
                },
            },
        ),
        types.FunctionDeclaration(
            name="get_workflow_progress",
            description="Inspect workflow completion progress and current step status.",
            parameters_json_schema={
                "type": "object",
                "properties": {
                    "workflow_id": {"type": "string"},
                    "workflow_title": {"type": "string"},
                },
            },
        ),
        types.FunctionDeclaration(
            name="list_workflows",
            description="List saved workflows, optionally filtered by status.",
            parameters_json_schema={
                "type": "object",
                "properties": {
                    "status": {"type": "string"},
                    "limit": {"type": "integer"},
                },
            },
        ),
        types.FunctionDeclaration(
            name="suggest_workflow_adjustment",
            description="Suggest non-destructive workflow adjustments when tasks shift.",
            parameters_json_schema={
                "type": "object",
                "properties": {
                    "workflow_id": {"type": "string"},
                    "workflow_title": {"type": "string"},
                },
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
    elif tool_name == "remember_information":
        inspection = _MEMORY_PRIVACY.inspect_text(
            str(cleaned_args.get("content") or ""),
            require_sensitive_confirmation=True,
            explicit_confirmed=False,
        )
        if inspection.is_credential:
            raise CognitiveInvalidResponseError(
                "Refused remember_information call containing sensitive credentials."
            )
        if inspection.requires_confirmation:
            requires_confirmation = True
            confirmation_reason = "sensitive_memory"
            confirmation_summary = (
                f'Save sensitive personal detail to Memory Vault: '
                f'"{inspection.redacted_preview[:100]}"?'
            )
    elif tool_name == "forget_memory":
        requires_confirmation = True
        if cleaned_args.get("delete_all"):
            confirmation_reason = "bulk_memory_deletion"
            confirmation_summary = "Delete ALL stored long-term memories permanently?"
        else:
            target = cleaned_args.get("target_query") or cleaned_args.get("memory_id") or "memory"
            confirmation_reason = "destructive_action"
            confirmation_summary = f'Forget stored memory matching "{target}"?'
    elif tool_name == "approve_workflow":
        if cleaned_args.get("decision", "approve") == "approve":
            target = (
                cleaned_args.get("workflow_title")
                or cleaned_args.get("workflow_id")
                or "workflow"
            )
            requires_confirmation = True
            confirmation_reason = "workflow_approval"
            confirmation_summary = f'Approve and unlock workflow "{target}" for execution?'
    elif tool_name == "cancel_workflow":
        target = (
            cleaned_args.get("workflow_title")
            or cleaned_args.get("workflow_id")
            or "workflow"
        )
        requires_confirmation = True
        confirmation_reason = "destructive_action"
        confirmation_summary = f'Cancel workflow "{target}"?'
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
