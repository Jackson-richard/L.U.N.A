"""Unit and API tests for Phase 7 Workflow Engine, DAG validation, security, and tools."""

from __future__ import annotations

import asyncio
import json
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient

from app.api.schemas.cognitive import (
    ContextSnapshot,
    DailyProgressSnapshot,
    PreferencesSnapshot,
)
from app.core.config import Settings
from app.core.errors import WorkflowSecurityError, WorkflowValidationError
from app.core.security import workflow_rate_limiter
from app.engines.cognitive.tools import validate_tool_call
from app.engines.workflow.models import (
    ALL_WORKFLOW_ACTIONS,
    WorkflowPlanDraft,
    WorkflowStepDraft,
    compute_plan_version_hash,
)
from app.engines.workflow.planner import WorkflowPlanner
from app.engines.workflow.recommender import (
    ActiveWorkflowSummaryInput,
    WorkflowRecommender,
)
from app.engines.workflow.validator import WorkflowValidator
from app.main import app


def _ctx(overdue: int = 0) -> ContextSnapshot:
    return ContextSnapshot(
        local_iso="2026-12-06T08:00:00+05:30",
        timezone="Asia/Kolkata",
        progress=DailyProgressSnapshot(pending_total=3, overdue_count=overdue),
        preferences=PreferencesSnapshot(),
    )


def _settings(token: str = "wf-dev-secret") -> Settings:
    return Settings(
        luna_env="test",
        gemini_api_key="dummy-key",
        luna_dev_token=token,
    )


def test_validator_detects_cycles_depth_secrets_and_unregistered_actions() -> None:
    validator = WorkflowValidator(max_steps=20, max_depth=5)

    cyclic = WorkflowPlanDraft(
        title="Cyclic Plan",
        objective="Test cycle detection",
        steps=[
            WorkflowStepDraft(
                step_key="a",
                title="Step A",
                action_type="GET_PENDING_TASKS",
                depends_on=["b"],
            ),
            WorkflowStepDraft(
                step_key="b",
                title="Step B",
                action_type="GET_DAILY_PROGRESS",
                depends_on=["a"],
            ),
        ],
    )
    with pytest.raises(WorkflowValidationError, match="Circular dependency"):
        validator.validate(cyclic)

    too_deep = WorkflowPlanDraft(
        title="Deep Chain",
        objective="Exceed max depth",
        steps=[
            WorkflowStepDraft(
                step_key=f"s{i}",
                title=f"Step {i}",
                action_type="GET_DAILY_PROGRESS",
                depends_on=[] if i == 1 else [f"s{i - 1}"],
            )
            for i in range(1, 7)
        ],
    )
    with pytest.raises(WorkflowValidationError, match="exceeds maximum allowed depth"):
        validator.validate(too_deep)

    with pytest.raises(WorkflowSecurityError, match="shell commands"):
        validator.validate(
            WorkflowPlanDraft(
                title="Unsafe Shell",
                objective="Attempt arbitrary execution",
                steps=[
                    WorkflowStepDraft(
                        step_key="s1",
                        title="Run subprocess.Popen('rm -rf /')",
                        action_type="GET_DAILY_PROGRESS",
                    )
                ],
            )
        )

    with pytest.raises(WorkflowSecurityError, match="Credentials"):
        validator.validate(
            WorkflowPlanDraft(
                title="Secret Leak",
                objective="Store password in task",
                steps=[
                    WorkflowStepDraft(
                        step_key="s1",
                        title="Save password",
                        action_type="CREATE_TASK",
                        inputs={"title": "password is SuperSecretPassword99!"},
                    )
                ],
            )
        )


def test_validator_computes_layers_approval_policy_and_hash_invalidation() -> None:
    validator = WorkflowValidator()
    draft = WorkflowPlanDraft(
        title="Exam Prep Sprint",
        objective="Prepare OS exam chapters",
        category="exam_preparation",
        steps=[
            WorkflowStepDraft(
                step_key="mem",
                title="Check goals",
                action_type="RETRIEVE_MEMORY",
                inputs={"query": "study preferences"},
            ),
            WorkflowStepDraft(
                step_key="t1",
                title="Review scheduling algorithms",
                action_type="CREATE_TASK",
                depends_on=["mem"],
                inputs={"title": "Review CPU scheduling"},
            ),
            WorkflowStepDraft(
                step_key="t2",
                title="Review virtual memory",
                action_type="CREATE_TASK",
                depends_on=["mem"],
                inputs={"title": "Review paging and TLB"},
            ),
        ],
    )
    validated = validator.validate(draft)
    assert validated.dag_depth == 2
    assert validated.execution_layers == [["mem"], ["t1", "t2"]]
    assert validated.requires_approval is True
    assert any("Bulk task creation" in r for r in validated.approval_reasons)

    # Modifying a step input changes plan_version_hash, invalidating old approval
    modified = draft.model_copy(
        update={
            "steps": [
                draft.steps[0],
                draft.steps[1],
                draft.steps[2].model_copy(
                    update={"inputs": {"title": "Review virtual memory & page faults"}}
                ),
            ]
        }
    )
    assert compute_plan_version_hash(modified) != validated.plan_version_hash


def test_planner_rejects_invalid_ai_action_and_supports_deterministic_fallback() -> None:
    class _FakeModels:
        @staticmethod
        async def generate_content(**_kwargs):
            payload = {
                "title": "Bad",
                "objective": "Do shell",
                "steps": [
                    {
                        "step_key": "s1",
                        "title": "Hack",
                        "action_type": "RUN_SHELL_SCRIPT",
                        "inputs": {},
                    }
                ],
            }
            return SimpleNamespace(text=json.dumps(payload))

    class BadActionClient:
        aio = SimpleNamespace(models=_FakeModels())

    planner = WorkflowPlanner(settings=_settings(), client=BadActionClient())  # type: ignore[arg-type]
    plan, model, used_ai, latency_ms = asyncio.run(
        planner.plan(
            objective="Prepare my study schedule for tomorrow's Java exam",
            context=_ctx(),
            allow_fallback=True,
        )
    )
    assert used_ai is False
    assert model == "deterministic_fallback"
    assert latency_ms >= 0
    assert plan.category == "exam_preparation"
    assert len(plan.steps) >= 3


def test_workflow_endpoints_and_recommender_respect_auth_and_non_mutation() -> None:
    workflow_rate_limiter.clear()
    app.dependency_overrides.clear()

    from app.core.config import get_settings

    test_cfg = Settings(luna_env="test", gemini_api_key="", luna_dev_token="wf-secret")
    app.dependency_overrides[get_settings] = lambda: test_cfg

    with TestClient(app) as client:
        st = client.get("/api/v1/workflow/status")
        assert st.status_code == 200
        assert len(st.json()["supported_actions"]) == len(ALL_WORKFLOW_ACTIONS)
        assert st.json()["max_steps"] == 20

        # Unauthorized without X-Luna-Token
        unauth = client.post(
            "/api/v1/workflow/plan",
            json={"objective": "Plan my day", "context": _ctx().model_dump()},
        )
        assert unauth.status_code == 401

        hdr = {"X-Luna-Token": "wf-secret"}
        planned = client.post(
            "/api/v1/workflow/plan",
            headers=hdr,
            json={
                "objective": "Create a 30-day Java learning roadmap",
                "context": _ctx().model_dump(),
            },
        )
        assert planned.status_code == 200
        body = planned.json()
        assert body["plan"]["category"] == "learning_roadmap"
        assert body["plan"]["requires_approval"] is True

        rec = client.post(
            "/api/v1/workflow/recommend",
            headers=hdr,
            json={
                "workflows": [
                    {
                        "workflow_id": "wf-1",
                        "title": "Java 30-Day Roadmap",
                        "status": "RUNNING",
                        "progress_percent": 40,
                        "failed_steps": 1,
                        "pending_steps": 3,
                    }
                ],
                "context": _ctx(overdue=4).model_dump(),
            },
        )
        assert rec.status_code == 200
        assert rec.json()["recommendations"][0]["recommendation_type"] == "retry_failed"

    recs_overload = WorkflowRecommender().analyze(
        workflows=[
            ActiveWorkflowSummaryInput(
                workflow_id="wf-2",
                title="Morning Routine",
                status="RUNNING",
                progress_percent=50,
            )
        ],
        context=_ctx(overdue=4),
    )
    assert recs_overload[0].recommendation_type == "pause_overload"
    assert recs_overload[0].requires_user_approval is True
    app.dependency_overrides.clear()


def test_workflow_cognitive_tools_enforce_approval_and_cancel_gates() -> None:
    ctx = _ctx()
    approve = validate_tool_call(
        "approve_workflow",
        {"workflow_title": "Java Roadmap", "decision": "approve"},
        ctx,
    )
    assert approve.requires_confirmation is True
    assert approve.confirmation_reason == "workflow_approval"

    cancel = validate_tool_call(
        "cancel_workflow",
        {"workflow_id": "wf-1"},
        ctx,
    )
    assert cancel.requires_confirmation is True
    assert cancel.confirmation_reason == "destructive_action"

    create = validate_tool_call(
        "create_workflow",
        {"objective": "Prepare my study schedule for tomorrow"},
        ctx,
    )
    assert create.requires_confirmation is False
