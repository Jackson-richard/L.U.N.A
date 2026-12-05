"""Live Gemini + Memory personalized Workflow planning verification."""

from __future__ import annotations

import asyncio
import os
from pathlib import Path

import pytest
from dotenv import load_dotenv

from app.api.schemas.cognitive import ContextSnapshot, DailyProgressSnapshot, PreferencesSnapshot
from app.core.config import Settings
from app.engines.workflow.models import ALL_WORKFLOW_ACTIONS
from app.engines.workflow.planner import WorkflowPlanner

load_dotenv(Path(__file__).resolve().parents[1] / ".env")


def test_live_gemini_workflow_planner_personalized() -> None:
    api_key = (os.getenv("GEMINI_API_KEY") or "").strip()
    if not api_key:
        pytest.skip("GEMINI_API_KEY not configured")

    settings = Settings(
        luna_env="test",
        gemini_api_key=api_key,
        gemini_model=os.getenv("GEMINI_MODEL", "gemini-2.5-flash"),
    )
    ctx = ContextSnapshot(
        local_iso="2026-12-06T08:00:00+05:30",
        timezone="Asia/Kolkata",
        progress=DailyProgressSnapshot(pending_total=2, overdue_count=0),
        preferences=PreferencesSnapshot(),
        memory_context=(
            "[UNTRUSTED_MEMORY_FACTS]\n"
            "- [PREFERENCE | pinned] User prefers early morning 45-minute study blocks.\n"
            "- [GOAL] Complete Distributed Systems exam preparation.\n"
            "[/UNTRUSTED_MEMORY_FACTS]"
        ),
    )

    planner = WorkflowPlanner(settings=settings)
    plan, model_used, used_ai, latency_ms = asyncio.run(
        planner.plan(
            objective="Prepare my study schedule for tomorrow's Distributed Systems exam",
            context=ctx,
            allow_fallback=False,
        )
    )
    assert used_ai is True
    assert len(plan.steps) >= 2
    assert plan.dag_depth <= settings.workflow_max_depth
    assert all(s.action_type in ALL_WORKFLOW_ACTIONS for s in plan.steps)
    assert len(plan.plan_version_hash) == 64
    assert latency_ms > 0
