"""Strongly typed Pydantic schemas for Workflow Engine endpoints."""

from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, Field

from app.api.schemas.cognitive import ContextSnapshot
from app.engines.workflow.models import (
    ValidatedWorkflowPlan,
    WorkflowDomainCategory,
    WorkflowPlanDraft,
    WorkflowPriority,
)
from app.engines.workflow.recommender import (
    ActiveWorkflowSummaryInput,
    WorkflowRecommendationItem,
)


class WorkflowStatusResponse(BaseModel):
    """Non-sensitive Workflow Engine capability and safety-limit summary."""

    status: Literal["ready", "local_fallback"]
    ai_planner_configured: bool
    planner_model: str
    supported_actions: list[str]
    supported_domains: list[str]
    max_steps: int
    max_depth: int


class WorkflowPlanRequest(BaseModel):
    """Request to convert a natural-language objective into a validated workflow plan."""

    objective: str = Field(..., min_length=3, max_length=2000)
    preferred_category: WorkflowDomainCategory | None = None
    priority: WorkflowPriority = "medium"
    allow_fallback: bool = True
    context: ContextSnapshot


class WorkflowPlanResponse(BaseModel):
    """Validated workflow plan ready for client preview/approval and SQLite persistence."""

    plan: ValidatedWorkflowPlan
    model: str
    used_ai: bool
    memory_personalized: bool = False
    planning_latency_ms: float


class WorkflowValidateRequest(BaseModel):
    """Validate an arbitrary or user-edited workflow draft cleanly."""

    draft: WorkflowPlanDraft


class WorkflowValidateResponse(BaseModel):
    """Validated workflow plan with DAG topological layers and SHA-256 version hash."""

    valid: bool = True
    plan: ValidatedWorkflowPlan


class WorkflowRecommendRequest(BaseModel):
    """Analyze active workflows alongside current Task/Progress context."""

    workflows: list[ActiveWorkflowSummaryInput] = Field(default_factory=list, max_length=20)
    context: ContextSnapshot


class WorkflowRecommendResponse(BaseModel):
    """Non-destructive workflow optimization or recovery recommendations."""

    recommendations: list[WorkflowRecommendationItem] = Field(default_factory=list)
    memory_personalized: bool = False
