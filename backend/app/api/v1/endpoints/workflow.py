"""Versioned Workflow Engine API endpoints."""

from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, Depends

from app.api.schemas.workflow import (
    WorkflowPlanRequest,
    WorkflowPlanResponse,
    WorkflowRecommendRequest,
    WorkflowRecommendResponse,
    WorkflowStatusResponse,
    WorkflowValidateRequest,
    WorkflowValidateResponse,
)
from app.core.auth import AuthenticatedUser, get_optional_authenticated_user
from app.core.config import Settings, get_settings
from app.core.security import enforce_workflow_rate_limit, verify_dev_access
from app.engines.memory.service import MemoryEngineService
from app.engines.workflow.models import ALL_WORKFLOW_ACTIONS
from app.engines.workflow.planner import WorkflowPlanner
from app.engines.workflow.recommender import WorkflowRecommender
from app.engines.workflow.validator import WorkflowValidator

router = APIRouter(prefix="/workflow", tags=["workflow"])

_SUPPORTED_DOMAINS = [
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


def get_workflow_planner(
    settings: Annotated[Settings, Depends(get_settings)],
) -> WorkflowPlanner:
    return WorkflowPlanner(settings=settings)


def get_workflow_validator(
    settings: Annotated[Settings, Depends(get_settings)],
) -> WorkflowValidator:
    return WorkflowValidator(
        max_steps=settings.workflow_max_steps,
        max_depth=settings.workflow_max_depth,
    )


@router.get(
    "/status",
    response_model=WorkflowStatusResponse,
    summary="Workflow Engine readiness, supported actions, and safety limits",
)
def get_workflow_status(
    settings: Annotated[Settings, Depends(get_settings)],
) -> WorkflowStatusResponse:
    configured = bool((settings.gemini_api_key or "").strip())
    return WorkflowStatusResponse(
        status="ready" if configured else "local_fallback",
        ai_planner_configured=configured,
        planner_model=settings.gemini_model,
        supported_actions=list(ALL_WORKFLOW_ACTIONS),
        supported_domains=_SUPPORTED_DOMAINS,
        max_steps=settings.workflow_max_steps,
        max_depth=settings.workflow_max_depth,
    )


@router.post(
    "/plan",
    response_model=WorkflowPlanResponse,
    dependencies=[Depends(verify_dev_access), Depends(enforce_workflow_rate_limit)],
    summary="Generate and validate a structured multi-step workflow plan",
)
async def plan_workflow(
    body: WorkflowPlanRequest,
    planner: Annotated[WorkflowPlanner, Depends(get_workflow_planner)],
    settings: Annotated[Settings, Depends(get_settings)],
    auth_user: Annotated[AuthenticatedUser | None, Depends(get_optional_authenticated_user)] = None,
) -> WorkflowPlanResponse:
    memory_personalized = False
    if auth_user is not None and not body.context.memory_context:
        mem_ctx = await MemoryEngineService(settings=settings).build_prompt_context(
            auth_user,
            query=f"workflow goal preferences routines {body.objective[:160]}",
            max_items=6,
        )
        if mem_ctx:
            body.context.memory_context = mem_ctx
            memory_personalized = True
    elif bool(body.context.memory_context):
        memory_personalized = True

    plan, model_used, used_ai, latency_ms = await planner.plan(
        objective=body.objective,
        context=body.context,
        preferred_category=body.preferred_category,
        priority=body.priority,
        allow_fallback=body.allow_fallback,
    )
    return WorkflowPlanResponse(
        plan=plan,
        model=model_used,
        used_ai=used_ai,
        memory_personalized=memory_personalized,
        planning_latency_ms=latency_ms,
    )


@router.post(
    "/validate",
    response_model=WorkflowValidateResponse,
    dependencies=[Depends(verify_dev_access), Depends(enforce_workflow_rate_limit)],
    summary="Validate workflow DAG, actions, safety rules, and approval requirements",
)
def validate_workflow(
    body: WorkflowValidateRequest,
    validator: Annotated[WorkflowValidator, Depends(get_workflow_validator)],
) -> WorkflowValidateResponse:
    validated = validator.validate(body.draft)
    return WorkflowValidateResponse(valid=True, plan=validated)


@router.post(
    "/recommend",
    response_model=WorkflowRecommendResponse,
    dependencies=[Depends(verify_dev_access), Depends(enforce_workflow_rate_limit)],
    summary="Recommend non-destructive workflow adjustments based on progress",
)
async def recommend_workflow_adjustments(
    body: WorkflowRecommendRequest,
    settings: Annotated[Settings, Depends(get_settings)],
    auth_user: Annotated[AuthenticatedUser | None, Depends(get_optional_authenticated_user)] = None,
) -> WorkflowRecommendResponse:
    memory_personalized = False
    if auth_user is not None and not body.context.memory_context:
        mem_ctx = await MemoryEngineService(settings=settings).build_prompt_context(
            auth_user,
            query="working hours schedule preferences workflow goals",
            max_items=4,
        )
        if mem_ctx:
            body.context.memory_context = mem_ctx
            memory_personalized = True
    elif bool(body.context.memory_context):
        memory_personalized = True

    recs = WorkflowRecommender().analyze(workflows=body.workflows, context=body.context)
    return WorkflowRecommendResponse(
        recommendations=recs,
        memory_personalized=memory_personalized,
    )
