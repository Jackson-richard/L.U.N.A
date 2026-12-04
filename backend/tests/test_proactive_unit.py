"""Unit tests for L.U.N.A. Proactive Engine message composition (mocked Gemini SDK)."""

from __future__ import annotations

import asyncio
from types import SimpleNamespace

from fastapi.testclient import TestClient
from google.genai import errors as genai_errors

from app.api.v1.endpoints.proactive import get_proactive_service
from app.core.config import Settings
from app.core.security import proactive_rate_limiter
from app.engines.proactive.service import ProactiveMessageService
from app.main import create_app


def _sample_context() -> dict:
    return {
        "local_iso": "2026-12-05T08:15:00+05:30",
        "timezone": "Asia/Kolkata",
        "today_tasks": [
            {
                "id": "t-1",
                "title": "Submit sprint review",
                "category": "work",
                "priority": "high",
                "status": "pending",
                "deadline": "2026-12-05T17:00:00+05:30",
                "estimated_minutes": 45,
                "recurrence_rule": "none",
                "is_overdue": False,
            }
        ],
        "pending_tasks": [],
        "completed_tasks": [],
        "overdue_tasks": [],
        "upcoming_deadlines": [],
        "progress": {
            "completed_today": 1,
            "pending_total": 1,
            "overdue_count": 0,
            "due_today_count": 1,
            "completion_rate": 50,
            "planned_minutes_today": 45,
            "completed_minutes_today": 20,
            "streak_days": 4,
            "weekly_completed_7d": 10,
        },
        "preferences": {
            "reminders_enabled": True,
            "deadline_alerts_enabled": True,
            "deadline_lead_minutes": 60,
            "morning_briefing_enabled": True,
            "morning_briefing_time": "08:00",
            "evening_review_enabled": True,
            "evening_review_time": "20:30",
            "quiet_hours_enabled": True,
            "quiet_hours_start": "22:00",
            "quiet_hours_end": "07:00",
        },
    }


def _setup_client(settings: Settings, handler=None) -> TestClient:
    proactive_rate_limiter.clear()
    app = create_app(settings)
    if handler is not None:

        def _factory(_key: str):
            async def generate_content(*, model: str, contents, config):
                return await handler(model, contents, config)

            return SimpleNamespace(
                aio=SimpleNamespace(models=SimpleNamespace(generate_content=generate_content))
            )

        svc = ProactiveMessageService(settings=settings, client_factory=_factory)
        app.dependency_overrides[get_proactive_service] = lambda: svc
    return TestClient(app)


def test_proactive_status_and_compose_success() -> None:
    async def ok_handler(_model, _contents, _config):
        return SimpleNamespace(
            text="Good morning! You have one priority task today: Submit sprint review."
        )

    settings = Settings(
        luna_env="test",
        luna_dev_token="",
        gemini_api_key="fake-proactive-key",
        luna_log_level="WARNING",
    )
    with _setup_client(settings, ok_handler) as client:
        status_res = client.get("/api/v1/proactive/status")
        assert status_res.status_code == 200
        assert status_res.json()["status"] == "ready"
        assert "DAILY_BRIEFING_DUE" in status_res.json()["supported_events"]

        comp_res = client.post(
            "/api/v1/proactive/compose",
            json={
                "event_type": "DAILY_BRIEFING_DUE",
                "priority": "NORMAL",
                "language_preference": "en",
                "personality_intensity": "balanced",
                "reason": "Morning briefing schedule matched",
                "focus_task_title": "Submit sprint review",
                "unfinished_prior_titles": ["Clean desk"],
                "context": _sample_context(),
            },
        )
        assert comp_res.status_code == 200
        body = comp_res.json()
        assert body["used_ai"] is True
        assert "Submit sprint review" in body["message"]


def test_proactive_auth_rate_limit_and_fallback_on_timeout() -> None:
    calls = {"models": []}

    async def slow_primary_then_ok(model, _contents, _config):
        calls["models"].append(model)
        if len(calls["models"]) == 1:
            await asyncio.sleep(0.25)
            return SimpleNamespace(text="late")
        return SimpleNamespace(text="Quick reminder: Submit sprint review is coming up.")

    settings = Settings(
        luna_env="test",
        luna_dev_token="proactive-secret",
        gemini_api_key="key",
        gemini_timeout_seconds=0.05,
        proactive_rate_limit_requests=1,
        proactive_rate_limit_window_seconds=60,
        luna_log_level="WARNING",
    )
    payload = {
        "event_type": "DEADLINE_APPROACHING",
        "priority": "HIGH",
        "reason": "Deadline within 60m",
        "focus_task_title": "Submit sprint review",
        "context": _sample_context(),
    }

    with _setup_client(settings, slow_primary_then_ok) as client:
        unauth = client.post("/api/v1/proactive/compose", json=payload)
        assert unauth.status_code == 401

        headers = {"X-Luna-Token": "proactive-secret"}
        ok = client.post("/api/v1/proactive/compose", json=payload, headers=headers)
        assert ok.status_code == 200
        assert ok.json()["model"] == settings.gemini_fallback_model

        limited = client.post("/api/v1/proactive/compose", json=payload, headers=headers)
        assert limited.status_code == 429


def test_proactive_unconfigured_or_quota_error_returns_structured_status() -> None:
    settings_no_key = Settings(luna_env="test", luna_dev_token="", gemini_api_key="")
    with _setup_client(settings_no_key) as client:
        st = client.get("/api/v1/proactive/status").json()
        assert st["status"] == "local_fallback"
        res = client.post(
            "/api/v1/proactive/compose",
            json={
                "event_type": "TASK_OVERDUE",
                "reason": "Overdue check",
                "context": _sample_context(),
            },
        )
        assert res.status_code == 503

    async def quota_fail(_model, _contents, _config):
        raise genai_errors.APIError(429, {"error": {"message": "Quota exceeded"}})

    settings_q = Settings(luna_env="test", luna_dev_token="", gemini_api_key="k")
    with _setup_client(settings_q, quota_fail) as client:
        q = client.post(
            "/api/v1/proactive/compose",
            json={
                "event_type": "TASK_OVERDUE",
                "reason": "Overdue check",
                "context": _sample_context(),
            },
        )
        assert q.status_code == 429
