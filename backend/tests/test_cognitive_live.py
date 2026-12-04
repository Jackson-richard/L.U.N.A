"""Live Gemini API integration tests (executed only when GEMINI_API_KEY is present)."""

from __future__ import annotations

import os

import pytest
from dotenv import load_dotenv
from fastapi.testclient import TestClient

from app.core.config import Settings
from app.core.security import cognitive_rate_limiter
from app.engines.cognitive.session_store import session_store
from app.main import create_app

load_dotenv(".env")
_LIVE_KEY = (os.getenv("GEMINI_API_KEY") or "").strip()


def _live_context() -> dict:
    return {
        "local_iso": "2026-12-05T09:00:00+05:30",
        "timezone": "Asia/Kolkata",
        "today_tasks": [],
        "pending_tasks": [],
        "completed_tasks": [],
        "overdue_tasks": [],
        "upcoming_deadlines": [],
        "progress": {
            "completed_today": 0,
            "pending_total": 0,
            "overdue_count": 0,
            "due_today_count": 0,
            "completion_rate": 0,
            "planned_minutes_today": 0,
            "completed_minutes_today": 0,
            "streak_days": 0,
            "weekly_completed_7d": 0,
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


@pytest.mark.skipif(not _LIVE_KEY, reason="GEMINI_API_KEY not configured for live integration test")
def test_live_gemini_chat_and_function_calling() -> None:
    cognitive_rate_limiter.clear()
    session_store.clear()
    settings = Settings(
        luna_env="test",
        luna_dev_token="",
        gemini_api_key=_LIVE_KEY,
        gemini_model=os.getenv("GEMINI_MODEL", "gemini-2.5-flash"),
        luna_log_level="WARNING",
    )
    client = TestClient(create_app(settings))

    # 1. Direct natural-language task creation -> should invoke create_task tool
    chat_res = client.post(
        "/api/v1/cognitive/chat",
        json={
            "conversation_id": "live-conv-1",
            "message": (
                "Create a high priority work task called 'Finalize Phase 3 report' "
                "due today at 6 PM."
            ),
            "context": _live_context(),
        },
    )
    assert chat_res.status_code == 200
    body = chat_res.json()
    assert body["status"] == "tool_calls_required"
    assert any(tc["tool_name"] == "create_task" for tc in body["tool_calls"])

    # 2. Submit simulated mobile execution result and verify grounded natural-language reply
    create_call = next(tc for tc in body["tool_calls"] if tc["tool_name"] == "create_task")
    result_res = client.post(
        "/api/v1/cognitive/tool-result",
        json={
            "conversation_id": "live-conv-1",
            "turn_id": body["turn_id"],
            "context": _live_context(),
            "results": [
                {
                    "action_id": create_call["action_id"],
                    "tool_name": "create_task",
                    "success": True,
                    "data": {
                        "task": {
                            "id": "task-live-1",
                            "title": "Finalize Phase 3 report",
                            "priority": "high",
                            "status": "pending",
                        }
                    },
                }
            ],
        },
    )
    assert result_res.status_code == 200
    final_body = result_res.json()
    assert final_body["status"] == "completed"
    assert len(final_body["reply"]) > 5
