"""Live Fish Audio integration tests (skipped cleanly when FISH_AUDIO_API_KEY is unset)."""

from __future__ import annotations

import pytest
from fastapi.testclient import TestClient

from app.core.config import get_settings
from app.core.security import voice_rate_limiter
from app.engines.voice.fish_audio import validate_audio_bytes
from app.main import create_app

_LIVE_CONFIGURED = bool((get_settings().fish_audio_api_key or "").strip())


@pytest.mark.skipif(not _LIVE_CONFIGURED, reason="FISH_AUDIO_API_KEY not configured")
def test_live_fish_audio_status_and_synthesis() -> None:
    voice_rate_limiter.clear()
    settings = get_settings()
    app = create_app(settings)
    headers = (
        {"X-Luna-Token": settings.luna_dev_token}
        if (settings.luna_dev_token or "").strip()
        else {}
    )

    with TestClient(app) as client:
        status_resp = client.get("/api/v1/voice/status", headers=headers)
        assert status_resp.status_code == 200
        status_data = status_resp.json()
        assert status_data["configured"] is True
        assert status_data["status"] == "ready"
        assert status_data["voice_id"] == settings.fish_audio_voice_id

        synth_resp = client.post(
            "/api/v1/voice/synthesize",
            headers=headers,
            json={
                "text": "Hello! LUNA voice synthesis check complete.",
                "speed": 1.0,
                "format": "mp3",
                "expression_style": "natural",
            },
        )
        assert synth_resp.status_code == 200
        assert synth_resp.headers["content-type"].startswith("audio/mpeg")
        assert len(synth_resp.content) > 1000
        validate_audio_bytes(synth_resp.content, "mp3")
