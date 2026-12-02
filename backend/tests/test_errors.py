"""Centralized error handling tests."""

from fastapi.testclient import TestClient

from app.core.config import Settings
from app.main import create_app


def test_unimplemented_engine_returns_structured_501() -> None:
    settings = Settings(luna_env="test", luna_log_level="WARNING")
    client = TestClient(create_app(settings))

    response = client.post("/api/v1/engines/cognitive/invoke")
    assert response.status_code == 501
    payload = response.json()
    assert payload["error"]["code"] == "ENGINE_NOT_IMPLEMENTED"
    assert payload["error"]["details"]["engine"] == "cognitive"
    assert payload["error"]["details"]["phase"] == 1
    assert payload["error"]["path"] == "/api/v1/engines/cognitive/invoke"
    assert payload["error"]["request_id"] is not None
