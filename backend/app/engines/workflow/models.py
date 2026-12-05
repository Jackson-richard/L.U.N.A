"""Typed domain models for L.U.N.A. Phase 7 Workflow Engine."""

from __future__ import annotations

import hashlib
import json
from typing import Any, Literal

from pydantic import BaseModel, Field

WorkflowStatus = Literal[
    "DRAFT",
    "AWAITING_APPROVAL",
    "READY",
    "RUNNING",
    "WAITING",
    "PAUSED",
    "COMPLETED",
    "FAILED",
    "CANCELLED",
]

WorkflowActionType = Literal[
    "CREATE_TASK",
    "UPDATE_TASK",
    "COMPLETE_TASK",
    "CREATE_SUBTASK",
    "SCHEDULE_REMINDER",
    "CANCEL_REMINDER",
    "RESCHEDULE_TASK",
    "GET_PENDING_TASKS",
    "GET_DAILY_PROGRESS",
    "GENERATE_BRIEFING",
    "GENERATE_REVIEW",
    "RETRIEVE_MEMORY",
    "SPEAK_MESSAGE",
    "SEND_LOCAL_NOTIFICATION",
    "WAIT_UNTIL",
    "REQUEST_USER_APPROVAL",
]

ALL_WORKFLOW_ACTIONS: tuple[WorkflowActionType, ...] = (
    "CREATE_TASK",
    "UPDATE_TASK",
    "COMPLETE_TASK",
    "CREATE_SUBTASK",
    "SCHEDULE_REMINDER",
    "CANCEL_REMINDER",
    "RESCHEDULE_TASK",
    "GET_PENDING_TASKS",
    "GET_DAILY_PROGRESS",
    "GENERATE_BRIEFING",
    "GENERATE_REVIEW",
    "RETRIEVE_MEMORY",
    "SPEAK_MESSAGE",
    "SEND_LOCAL_NOTIFICATION",
    "WAIT_UNTIL",
    "REQUEST_USER_APPROVAL",
)

WorkflowDomainCategory = Literal[
    "daily_planning",
    "exam_preparation",
    "interview_preparation",
    "learning_roadmap",
    "project_development",
    "habit_tracking",
    "personal_routine",
    "weekly_review",
    "career_goal",
    "custom",
]

WorkflowPriority = Literal["low", "medium", "high", "critical"]


class WorkflowStepDraft(BaseModel):
    """Single validated step inside a workflow plan."""

    step_key: str = Field(..., min_length=1, max_length=64)
    title: str = Field(..., min_length=1, max_length=200)
    description: str = Field(default="", max_length=500)
    action_type: WorkflowActionType
    inputs: dict[str, Any] = Field(default_factory=dict)
    depends_on: list[str] = Field(default_factory=list, max_length=10)
    condition_if_step_succeeded: str | None = Field(default=None, max_length=64)
    timeout_ms: int = Field(default=15000, ge=1000, le=120000)
    max_retries: int = Field(default=2, ge=0, le=5)


class WorkflowDependencyEdge(BaseModel):
    """Directed dependency edge: step_key executes only after depends_on_step_key."""

    step_key: str = Field(..., min_length=1, max_length=64)
    depends_on_step_key: str = Field(..., min_length=1, max_length=64)


class ScheduleSuggestion(BaseModel):
    """Recommended cadence for one-time or recurring workflow scheduling."""

    schedule_kind: Literal[
        "once",
        "daily",
        "weekly",
        "custom",
        "task_completed",
        "deadline_approaching",
    ] = "once"
    suggested_time: str | None = Field(default=None, max_length=64)
    rationale: str = Field(default="", max_length=240)


class WorkflowPlanDraft(BaseModel):
    """Complete structured workflow plan prior to client SQLite persistence."""

    title: str = Field(..., min_length=1, max_length=200)
    objective: str = Field(..., min_length=3, max_length=2000)
    category: WorkflowDomainCategory = "custom"
    priority: WorkflowPriority = "medium"
    deadline: str | None = Field(default=None, max_length=64)
    steps: list[WorkflowStepDraft] = Field(..., min_length=1, max_length=20)
    schedule_suggestion: ScheduleSuggestion = Field(default_factory=ScheduleSuggestion)


class ValidatedWorkflowPlan(WorkflowPlanDraft):
    """Validated plan annotated with approval policy, DAG depth, and version hash."""

    dependencies: list[WorkflowDependencyEdge] = Field(default_factory=list)
    execution_layers: list[list[str]] = Field(default_factory=list)
    dag_depth: int = 1
    requires_approval: bool = False
    approval_reasons: list[str] = Field(default_factory=list)
    preview_summary: str = ""
    plan_version_hash: str = ""


def compute_plan_version_hash(plan: WorkflowPlanDraft) -> str:
    """Compute a stable SHA-256 hash binding approval strictly to plan contents."""
    canonical = {
        "title": plan.title.strip(),
        "objective": plan.objective.strip(),
        "category": plan.category,
        "priority": plan.priority,
        "deadline": plan.deadline,
        "steps": [
            {
                "step_key": s.step_key,
                "action_type": s.action_type,
                "title": s.title.strip(),
                "inputs": s.inputs,
                "depends_on": sorted(s.depends_on),
                "condition_if_step_succeeded": s.condition_if_step_succeeded,
            }
            for s in plan.steps
        ],
    }
    encoded = json.dumps(canonical, sort_keys=True, separators=(",", ":"))
    return hashlib.sha256(encoded.encode("utf-8")).hexdigest()
