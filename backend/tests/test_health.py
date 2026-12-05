"""Health and engine manifest endpoint tests."""

from fastapi.testclient import TestClient

from app.core.config import Settings
from app.main import create_app


def _make_client() -> TestClient:
    settings = Settings(luna_env="test", luna_log_level="WARNING")
    return TestClient(create_app(settings))


def test_root_health_check() -> None:
    client = _make_client()
    response = client.get("/health")
    assert response.status_code == 200
    data = response.json()
    assert data["status"] == "ok"
    assert data["service"] == "L.U.N.A. Backend"
    assert data["environment"] == "test"
    assert data["phase"] == 1
    assert "timestamp" in data
    assert "X-Request-ID" in response.headers


def test_v1_health_check() -> None:
    client = _make_client()
    response = client.get("/api/v1/health")
    assert response.status_code == 200
    assert response.json()["status"] == "ok"


def test_v1_engines_status_lists_all_seven_engines() -> None:
    client = _make_client()
    response = client.get("/api/v1/engines/status")
    assert response.status_code == 200
    data = response.json()
    assert data["phase"] == 1
    engine_ids = {item["id"] for item in data["engines"]}
    assert engine_ids == {
        "cognitive",
        "memory",
        "proactive",
        "voice",
        "task",
        "workflow",
        "background",
    }
    for item in data["engines"]:
        if item["id"] in {"cognitive", "memory", "voice", "proactive", "workflow"}:
            assert item["status"] == "active"
        else:
            assert item["status"] == "phase1_placeholder"
