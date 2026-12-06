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


def test_readiness_endpoint_reflects_configuration_and_prod_gate() -> None:
    unconfigured_prod = Settings(
        _env_file=None,
        luna_env="production",
        luna_log_level="WARNING",
        gemini_api_key=None,
        fish_audio_api_key=None,
        supabase_url=None,
        supabase_publishable_key=None,
        supabase_secret_key=None,
        supabase_service_role_key=None,
    )
    prod_client = TestClient(create_app(unconfigured_prod))
    r_unconf = prod_client.get("/ready")
    assert r_unconf.status_code == 503
    assert r_unconf.json()["status"] == "degraded"
    assert r_unconf.json()["phase"] == 9

    configured_prod = Settings(
        _env_file=None,
        luna_env="production",
        luna_app_version="1.0.0",
        luna_log_level="WARNING",
        gemini_api_key="test-gem",
        fish_audio_api_key="test-fish",
        supabase_url="https://example.supabase.co",
        supabase_publishable_key="sb_publishable_test",
    )
    ready_client = TestClient(create_app(configured_prod))
    r_ready = ready_client.get("/ready")
    assert r_ready.status_code == 200
    assert r_ready.json()["status"] == "ready"
    assert r_ready.json()["version"] == "1.0.0"
