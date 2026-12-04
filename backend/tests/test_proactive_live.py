"""Live Gemini Proactive message composition tests (skipped cleanly when key unset)."""

from __future__ import annotations

import os

import pytest
from fastapi.testclient import TestClient

from app.core.config import Settings, get_settings
from app.core.security import proactive_rate_limiter
from app.main import create_app

_LIVE_KEY = (get_settings().gemini_api_key or "").strip()


@pytest.mark.skipif(not _LIVE_KEY, reason="GEMINI_API_KEY not configured")
def test_live_proactive_morning_briefing_compose() -> None:
    proactive_rate_limiter.clear()
    settings = Settings(
        luna_env="test",
        luna_dev_token="",
        gemini_api_key=_LIVE_KEY,
        gemini_model=os.getenv("GEMINI_MODEL", "gemini-2.5-flash"),
        luna_log_level="WARNING",
    )
    app = create_app(settings)
    with TestClient(app) as client:
        res = client.post(
            "/api/v1/proactive/compose",
            json={
                "event_type": "DAILY_BRIEFING_DUE",
                "priority": "NORMAL",
                "language_preference": "en",
                "personality_intensity": "balanced",
                "reason": "Morning briefing schedule triggered",
                "focus_task_title": "Finalize quarterly report",
                "unfinished_prior_titles": ["Send client invoice"],
                "context": {
                    "local_iso": "2026-12-05T08:05:00+05:30",
                    "timezone": "Asia/Kolkata",
                    "today_tasks": [
                        {
                            "id": "t-live-1",
                            "title": "Finalize quarterly report",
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
                        "completed_today": 0,
                        "pending_total": 2,
                        "overdue_count": 0,
                        "due_today_count": 1,
                        "completion_rate": 0,
                        "planned_minutes_today": 45,
                        "completed_minutes_today": 0,
                        "streak_days": 2,
                        "weekly_completed_7d": 5,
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
                },
            },
        )
    assert res.status_code == 200
    data = res.json()
    assert data["used_ai"] is True
    assert len(data["message"]) > 12
    assert "report" in data["message"].lower() or "invoice" in data["message"].lower()
