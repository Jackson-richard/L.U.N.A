"""Unit and integration tests for L.U.N.A. Cognitive Engine (mocked Gemini SDK)."""

from __future__ import annotations

import asyncio
from types import SimpleNamespace

from fastapi.testclient import TestClient
from google.genai import errors as genai_errors

from app.api.schemas.cognitive import ContextSnapshot, TaskSnapshotItem
from app.core.config import Settings
from app.core.security import cognitive_rate_limiter
from app.engines.cognitive.context_builder import build_context_block
from app.engines.cognitive.service import CognitiveEngineService
from app.engines.cognitive.session_store import session_store
from app.engines.cognitive.tools import validate_tool_call
from app.main import create_app


def _sample_context() -> dict:
    return {
        "local_iso": "2026-12-05T10:00:00+05:30",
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
        "pending_tasks": [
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
            },
            {
                "id": "t-2",
                "title": "Review budget notes",
                "category": "finance",
                "priority": "medium",
                "status": "pending",
                "deadline": None,
                "estimated_minutes": 20,
                "recurrence_rule": "none",
                "is_overdue": False,
            },
        ],
        "completed_tasks": [],
        "overdue_tasks": [],
        "upcoming_deadlines": [],
        "progress": {
            "completed_today": 1,
            "pending_total": 2,
            "overdue_count": 0,
            "due_today_count": 1,
            "completion_rate": 33,
            "planned_minutes_today": 65,
            "completed_minutes_today": 20,
            "streak_days": 3,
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
    }


def _make_text_response(text: str):
    part = SimpleNamespace(text=text, function_call=None)
    content = SimpleNamespace(role="model", parts=[part])
    candidate = SimpleNamespace(content=content, finish_reason="STOP")
    return SimpleNamespace(candidates=[candidate], function_calls=[], text=text)


def _make_function_call_response(name: str, args: dict):
    fc = SimpleNamespace(name=name, args=args)
    part = SimpleNamespace(text=None, function_call=fc)
    content = SimpleNamespace(role="model", parts=[part])
    candidate = SimpleNamespace(content=content, finish_reason="TOOL_CALL")
    return SimpleNamespace(candidates=[candidate], function_calls=[fc], text=None)


class _FakeAsyncModels:
    def __init__(self, handler):
        self._handler = handler

    async def generate_content(self, *, model: str, contents, config):
        return await self._handler(model, contents, config)

    async def generate_content_stream(self, *, model: str, contents, config):
        res = await self._handler(model, contents, config)

        async def _gen():
            yield res

        return _gen()


def _make_fake_client_factory(handler):
    def _factory(_api_key: str):
        return SimpleNamespace(aio=SimpleNamespace(models=_FakeAsyncModels(handler)))

    return _factory


def _setup_app(settings: Settings, handler=None):
    cognitive_rate_limiter.clear()
    session_store.clear()
    app = create_app(settings)
    if handler is not None:
        from app.api.v1.endpoints.cognitive import get_cognitive_service

        service = CognitiveEngineService(
            settings=settings,
            store=session_store,
            client_factory=_make_fake_client_factory(handler),
        )
        app.dependency_overrides[get_cognitive_service] = lambda: service
    return TestClient(app)


def test_cognitive_status_does_not_expose_key() -> None:
    settings = Settings(
        luna_env="test",
        luna_dev_token="",
        gemini_api_key="secret-test-key",
        luna_log_level="WARNING",
    )
    client = _setup_app(settings)
    res = client.get("/api/v1/cognitive/status")
    assert res.status_code == 200
    body = res.json()
    assert body["configured"] is True
    assert body["status"] == "ready"
    assert "secret-test-key" not in res.text
    assert "create_task" in body["tools"]
    assert "remember_information" in body["tools"]
    assert "create_workflow" in body["tools"]
    assert len(body["tools"]) == 30


def test_unconfigured_api_key_returns_503() -> None:
    settings = Settings(
        luna_env="test",
        luna_dev_token="",
        gemini_api_key=None,
        luna_log_level="WARNING",
    )
    client = _setup_app(settings)
    res = client.post(
        "/api/v1/cognitive/chat",
        json={
            "conversation_id": "conv-1",
            "message": "Hello LUNA",
            "context": _sample_context(),
        },
    )
    assert res.status_code == 503
    assert res.json()["error"]["code"] == "GEMINI_NOT_CONFIGURED"


def test_chat_function_call_and_duplicate_action_prevention() -> None:
    calls = {"count": 0}

    async def handler(_model, _contents, _config):
        calls["count"] += 1
        if calls["count"] == 1:
            return _make_function_call_response(
                "create_task",
                {"title": "Buy groceries", "priority": "high", "category": "personal"},
            )
        return _make_text_response("Added 'Buy groceries' to your high-priority personal tasks.")

    settings = Settings(
        luna_env="test",
        luna_dev_token="",
        gemini_api_key="fake-key",
        luna_log_level="WARNING",
    )
    client = _setup_app(settings, handler)

    chat_res = client.post(
        "/api/v1/cognitive/chat",
        json={
            "conversation_id": "conv-1",
            "message": "Add a high-priority personal task to buy groceries",
            "context": _sample_context(),
        },
    )
    assert chat_res.status_code == 200
    data = chat_res.json()
    assert data["status"] == "tool_calls_required"
    assert len(data["tool_calls"]) == 1
    tool = data["tool_calls"][0]
    assert tool["tool_name"] == "create_task"
    assert tool["requires_confirmation"] is False
    action_id = tool["action_id"]

    tool_result_payload = {
        "conversation_id": "conv-1",
        "turn_id": data["turn_id"],
        "context": _sample_context(),
        "results": [
            {
                "action_id": action_id,
                "tool_name": "create_task",
                "success": True,
                "data": {"task": {"id": "t-99", "title": "Buy groceries"}},
            }
        ],
    }
    res2 = client.post("/api/v1/cognitive/tool-result", json=tool_result_payload)
    assert res2.status_code == 200
    assert res2.json()["status"] == "completed"
    assert "Buy groceries" in res2.json()["reply"]

    # Duplicate submission with the same action_id must be rejected (409)
    dup = client.post("/api/v1/cognitive/tool-result", json=tool_result_payload)
    assert dup.status_code == 409
    assert dup.json()["error"]["code"] == "DUPLICATE_ACTION_ID"


def test_destructive_and_ambiguous_tool_validation_requires_confirmation() -> None:
    ctx = ContextSnapshot(
        local_iso="2026-12-05T10:00:00Z",
        pending_tasks=[
            TaskSnapshotItem(id="1", title="Review sprint notes"),
            TaskSnapshotItem(id="2", title="Review budget draft"),
        ],
    )

    delete_call = validate_tool_call("delete_task", {"task_title": "Review sprint notes"}, ctx)
    assert delete_call.requires_confirmation is True
    assert delete_call.confirmation_reason == "destructive_action"

    ambiguous_call = validate_tool_call("complete_task", {"task_title": "Review"}, ctx)
    assert ambiguous_call.requires_confirmation is True
    assert ambiguous_call.confirmation_reason == "ambiguous_task_match"

    reschedule_unauth = validate_tool_call(
        "reschedule_task",
        {"task_id": "1", "new_deadline": "2026-12-06T10:00:00Z", "user_authorized": False},
        ctx,
    )
    assert reschedule_unauth.requires_confirmation is True


def test_invalid_credentials_quota_timeout_and_malformed_outputs() -> None:
    async def auth_fail(_model, _contents, _config):
        raise genai_errors.APIError(401, {"error": {"message": "API key not valid"}})

    settings = Settings(
        luna_env="test",
        luna_dev_token="",
        gemini_api_key="bad-key",
        luna_log_level="WARNING",
    )
    client = _setup_app(settings, auth_fail)
    r_auth = client.post(
        "/api/v1/cognitive/chat",
        json={"conversation_id": "c", "message": "Hi", "context": _sample_context()},
    )
    assert r_auth.status_code == 502
    assert r_auth.json()["error"]["code"] == "GEMINI_AUTH_ERROR"

    async def quota_fail(_model, _contents, _config):
        raise genai_errors.APIError(429, {"error": {"message": "Quota exceeded"}})

    settings_fast = Settings(
        luna_env="test",
        luna_dev_token="",
        gemini_api_key="key",
        gemini_max_retries=0,
        luna_log_level="WARNING",
    )
    client_q = _setup_app(settings_fast, quota_fail)
    r_quota = client_q.post(
        "/api/v1/cognitive/chat",
        json={"conversation_id": "c", "message": "Hi", "context": _sample_context()},
    )
    assert r_quota.status_code == 429
    assert r_quota.json()["error"]["code"] == "GEMINI_QUOTA_EXCEEDED"

    async def timeout_fail(_model, _contents, _config):
        await asyncio.sleep(0.2)
        return _make_text_response("late")

    settings_to = Settings(
        luna_env="test",
        luna_dev_token="",
        gemini_api_key="key",
        gemini_timeout_seconds=0.02,
        gemini_max_retries=0,
        luna_log_level="WARNING",
    )
    client_to = _setup_app(settings_to, timeout_fail)
    r_to = client_to.post(
        "/api/v1/cognitive/chat",
        json={"conversation_id": "c", "message": "Hi", "context": _sample_context()},
    )
    assert r_to.status_code == 504
    assert r_to.json()["error"]["code"] == "GEMINI_TIMEOUT"

    async def malformed_tool(_model, _contents, _config):
        return _make_function_call_response("nonexistent_tool", {})

    client_bad = _setup_app(settings_fast, malformed_tool)
    r_bad = client_bad.post(
        "/api/v1/cognitive/chat",
        json={"conversation_id": "c", "message": "Hi", "context": _sample_context()},
    )
    assert r_bad.status_code == 502
    assert r_bad.json()["error"]["code"] == "GEMINI_INVALID_RESPONSE"


def test_dev_token_and_rate_limiting() -> None:
    async def ok_handler(_model, _contents, _config):
        return _make_text_response("Ready.")

    settings = Settings(
        luna_env="test",
        gemini_api_key="key",
        luna_dev_token="dev-secret-123",
        cognitive_rate_limit_requests=2,
        cognitive_rate_limit_window_seconds=60,
        luna_log_level="WARNING",
    )
    client = _setup_app(settings, ok_handler)

    unauth = client.post(
        "/api/v1/cognitive/chat",
        json={"conversation_id": "c", "message": "Hi", "context": _sample_context()},
    )
    assert unauth.status_code == 401

    headers = {"X-Luna-Token": "dev-secret-123"}
    for _ in range(2):
        ok = client.post(
            "/api/v1/cognitive/chat",
            headers=headers,
            json={"conversation_id": "c", "message": "Hi", "context": _sample_context()},
        )
        assert ok.status_code == 200

    limited = client.post(
        "/api/v1/cognitive/chat",
        headers=headers,
        json={"conversation_id": "c", "message": "Hi", "context": _sample_context()},
    )
    assert limited.status_code == 429
    assert limited.json()["error"]["code"] == "RATE_LIMIT_EXCEEDED"


def test_streaming_sse_and_context_pruning() -> None:
    async def stream_handler(_model, _contents, _config):
        return _make_text_response("Hello from LUNA stream.")

    settings = Settings(
        luna_env="test",
        luna_dev_token="",
        gemini_api_key="key",
        luna_log_level="WARNING",
    )
    client = _setup_app(settings, stream_handler)
    res = client.post(
        "/api/v1/cognitive/chat",
        json={
            "conversation_id": "conv-stream",
            "message": "Morning check-in",
            "stream": True,
            "context": _sample_context(),
        },
    )
    assert res.status_code == 200
    assert "text/event-stream" in res.headers["content-type"]
    assert "Hello from LUNA stream." in res.text

    ctx = ContextSnapshot.model_validate(_sample_context())
    block = build_context_block(ctx, "Earlier discussed work priorities.")
    assert "Submit sprint review" in block
    assert "Earlier discussed work priorities." in block


def test_release_supabase_jwt_authenticates_without_dev_token(monkeypatch) -> None:
    async def ok_handler(_model, _contents, _config):
        return _make_text_response("Got it, all set.")

    from app.core import auth as core_auth
    from app.core import security as core_security

    async def fake_verify_supabase_token(token: str, settings, http_client=None):
        if token != "valid-release-jwt":
            from app.core.errors import UnauthorizedError

            raise UnauthorizedError("Invalid token")
        return core_auth.AuthenticatedUser(user_id="user-rel-1", email="luna@example.com")

    monkeypatch.setattr(core_security, "verify_supabase_token", fake_verify_supabase_token)
    monkeypatch.setattr(core_auth, "verify_supabase_token", fake_verify_supabase_token)

    settings = Settings(
        luna_env="production",
        gemini_api_key="key",
        luna_dev_token="server-only-dev-secret",
        supabase_url="https://example.supabase.co",
        supabase_publishable_key="sb_publishable_test",
        luna_log_level="WARNING",
    )
    client = _setup_app(settings, ok_handler)

    # Missing credentials in production fail closed cleanly
    unauth = client.post(
        "/api/v1/cognitive/chat",
        json={"conversation_id": "c-rel", "message": "Hi", "context": _sample_context()},
    )
    assert unauth.status_code == 401

    # Valid Supabase user JWT succeeds without X-Luna-Token (release APK flow)
    ok = client.post(
        "/api/v1/cognitive/chat",
        headers={"Authorization": "Bearer valid-release-jwt"},
        json={"conversation_id": "c-rel", "message": "Hi", "context": _sample_context()},
    )
    assert ok.status_code == 200
    assert ok.json()["reply"] == "Got it, all set."
