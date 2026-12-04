"""Unit and integration tests for L.U.N.A. Voice Engine (mocked Fish Audio)."""

from __future__ import annotations

from collections.abc import AsyncIterator

import pytest
from fastapi.testclient import TestClient

from app.api.v1.endpoints.voice import get_voice_service, get_voice_service_ws
from app.core.config import Settings
from app.core.errors import (
    VoiceAuthError,
    VoiceCreditExhaustedError,
    VoiceInvalidAudioError,
    VoiceRateLimitError,
    VoiceTimeoutError,
)
from app.core.security import voice_rate_limiter
from app.engines.voice.config import sanitize_speech_text
from app.engines.voice.fish_audio import validate_audio_bytes
from app.engines.voice.provider import (
    VoiceProviderStatus,
    VoiceSynthesisRequest,
    VoiceSynthesisResult,
)
from app.engines.voice.service import VoiceService
from app.engines.voice.streaming import AudioStreamingService
from app.main import create_app

FAKE_MP3 = b"\xff\xfb\x90\xc4" + (b"\x00" * 128)
FAKE_WAV = b"RIFF" + (b"\x00" * 128)
FAKE_OPUS = b"OggS" + (b"\x00" * 128)


class _StubVoiceProvider:
    def __init__(self) -> None:
        self.calls = 0
        self.error_to_raise: Exception | None = None
        self.status_error: str | None = None
        self.configured = True

    async def check_availability(self) -> VoiceProviderStatus:
        return VoiceProviderStatus(
            provider="fish_audio",
            configured=self.configured,
            model="s2.1-pro-free",
            voice_id="5bbd039a382c483fa5f6a1fed89d0b2c",
            voice_title="FRIDAY",
            voice_state="trained",
            error=self.status_error,
        )

    async def synthesize(self, req: VoiceSynthesisRequest) -> VoiceSynthesisResult:
        self.calls += 1
        if self.error_to_raise is not None:
            raise self.error_to_raise
        payload = FAKE_MP3 if req.audio_format == "mp3" else FAKE_WAV
        return VoiceSynthesisResult(
            audio_bytes=payload,
            content_type="audio/mpeg" if req.audio_format == "mp3" else "audio/wav",
            audio_format=req.audio_format,
            provider="fish_audio",
            model=req.model,
            voice_id=req.voice_id,
            ttfa_ms=120.0,
            total_ms=150.0,
            cache_hit=False,
        )

    async def stream_synthesize(self, req: VoiceSynthesisRequest) -> AsyncIterator[bytes]:
        self.calls += 1
        if self.error_to_raise is not None:
            raise self.error_to_raise
        yield FAKE_MP3[:64]
        yield FAKE_MP3[64:]

    async def stream_websocket_tts(
        self,
        text_chunks: AsyncIterator[str],
        req: VoiceSynthesisRequest,
    ) -> AsyncIterator[bytes]:
        collected: list[str] = []
        async for chunk in text_chunks:
            collected.append(chunk)
        if not collected:
            return
        yield FAKE_MP3[:64]
        yield FAKE_MP3[64:]


def _test_settings(**overrides) -> Settings:
    defaults = {
        "fish_audio_api_key": "test-fish-secret-should-never-leak",
        "fish_audio_voice_id": "5bbd039a382c483fa5f6a1fed89d0b2c",
        "fish_audio_model": "s2.1-pro-free",
        "luna_dev_token": "",
        "voice_rate_limit_requests": 20,
        "voice_rate_limit_window_seconds": 60,
    }
    defaults.update(overrides)
    return Settings(**defaults)


def test_sanitize_speech_text_cleans_markdown_and_caps_length() -> None:
    raw = (
        "# Morning Plan\n"
        "- Finish **review** [link](https://example.com)\n"
        "```python\nprint('ignore me')\n```\n"
        "Call `mom` at 5pm."
    )
    cleaned = sanitize_speech_text(raw, max_chars=200)
    assert "#" not in cleaned
    assert "**" not in cleaned
    assert "https://example.com" not in cleaned
    assert "print('ignore me')" not in cleaned
    assert "Morning Plan, Finish review link" in cleaned
    assert "Call mom at 5pm." in cleaned


def test_validate_audio_bytes_rejects_invalid_and_accepts_headers() -> None:
    validate_audio_bytes(FAKE_MP3, "mp3")
    validate_audio_bytes(b"ID3" + (b"\x00" * 100), "mp3")
    validate_audio_bytes(FAKE_WAV, "wav")
    validate_audio_bytes(FAKE_OPUS, "opus")

    with pytest.raises(VoiceInvalidAudioError):
        validate_audio_bytes(b"short", "mp3")

    with pytest.raises(VoiceInvalidAudioError):
        validate_audio_bytes(b'{"detail":"error"}' + (b" " * 80), "mp3")

    with pytest.raises(VoiceInvalidAudioError):
        validate_audio_bytes(b"NOT_MP3" + (b"\x00" * 100), "mp3")


def test_audio_streaming_cache_lru_and_cleanup() -> None:
    cache = AudioStreamingService(max_items=2, ttl_seconds=120)
    try:
        res1 = VoiceSynthesisResult(
            audio_bytes=FAKE_MP3,
            content_type="audio/mpeg",
            audio_format="mp3",
            provider="fish_audio",
            model="s2.1-pro-free",
            voice_id="v1",
            ttfa_ms=50.0,
            total_ms=60.0,
        )
        cache.store("k1", res1)
        cache.store("k2", res1)
        assert cache.get_cached("k1") is not None
        assert cache.get_cached("k1").cache_hit is True  # type: ignore[union-attr]
        cache.store("k3", res1)
        # k2 was least-recently used after k1 was accessed
        assert cache.get_cached("k2") is None
        assert cache.get_cached("k3") is not None
    finally:
        cache.cleanup()


def test_voice_status_endpoint_never_leaks_secret() -> None:
    voice_rate_limiter.clear()
    settings = _test_settings()
    app = create_app(settings)
    stub = _StubVoiceProvider()
    streaming = AudioStreamingService()
    svc = VoiceService(settings=settings, provider=stub, streaming_service=streaming)
    app.dependency_overrides[get_voice_service] = lambda: svc

    with TestClient(app) as client:
        resp = client.get("/api/v1/voice/status")
    streaming.cleanup()

    assert resp.status_code == 200
    body = resp.json()
    assert body["status"] == "ready"
    assert body["configured"] is True
    assert body["voice_id"] == "5bbd039a382c483fa5f6a1fed89d0b2c"
    assert "test-fish-secret-should-never-leak" not in resp.text


def test_voice_status_unconfigured_without_api_key() -> None:
    settings = _test_settings(fish_audio_api_key="")
    app = create_app(settings)
    with TestClient(app) as client:
        resp = client.get("/api/v1/voice/status")
    assert resp.status_code == 200
    assert resp.json()["status"] == "unconfigured"
    assert resp.json()["configured"] is False


def test_voice_synthesize_caches_streams_and_maps_errors() -> None:
    voice_rate_limiter.clear()
    settings = _test_settings(luna_dev_token="dev-secret")
    app = create_app(settings)
    stub = _StubVoiceProvider()
    streaming = AudioStreamingService()
    svc = VoiceService(settings=settings, provider=stub, streaming_service=streaming)
    app.dependency_overrides[get_voice_service] = lambda: svc

    headers = {"X-Luna-Token": "dev-secret"}
    try:
        with TestClient(app) as client:
            unauth = client.post("/api/v1/voice/synthesize", json={"text": "Hello"})
            assert unauth.status_code == 401

            ok1 = client.post(
                "/api/v1/voice/synthesize",
                json={"text": "Hey **there**!", "speed": 1.0, "format": "mp3"},
                headers=headers,
            )
            assert ok1.status_code == 200
            assert ok1.headers["content-type"].startswith("audio/mpeg")
            assert ok1.headers["x-voice-cache-hit"] == "false"
            assert ok1.content == FAKE_MP3
            assert stub.calls == 1

            ok2 = client.post(
                "/api/v1/voice/synthesize",
                json={"text": "Hey there!", "speed": 1.0, "format": "mp3"},
                headers=headers,
            )
            assert ok2.status_code == 200
            assert ok2.headers["x-voice-cache-hit"] == "true"
            assert stub.calls == 1

            streamed = client.post(
                "/api/v1/voice/synthesize",
                json={"text": "Streaming check", "stream": True},
                headers=headers,
            )
            assert streamed.status_code == 200
            assert streamed.content == FAKE_MP3

            preview = client.post("/api/v1/voice/preview", json={}, headers=headers)
            assert preview.status_code == 200
            assert preview.content == FAKE_MP3

            for err, expected_status in [
                (VoiceCreditExhaustedError(), 402),
                (VoiceAuthError(), 502),
                (VoiceRateLimitError(), 429),
                (VoiceTimeoutError(15.0), 504),
            ]:
                stub.error_to_raise = err
                failed = client.post(
                    "/api/v1/voice/synthesize",
                    json={"text": f"Fail {expected_status}"},
                    headers=headers,
                )
                assert failed.status_code == expected_status
    finally:
        streaming.cleanup()


def test_voice_rate_limiting_enforced() -> None:
    voice_rate_limiter.clear()
    settings = _test_settings(voice_rate_limit_requests=2, voice_rate_limit_window_seconds=60)
    app = create_app(settings)
    stub = _StubVoiceProvider()
    streaming = AudioStreamingService()
    svc = VoiceService(settings=settings, provider=stub, streaming_service=streaming)
    app.dependency_overrides[get_voice_service] = lambda: svc

    try:
        with TestClient(app) as client:
            r1 = client.post("/api/v1/voice/synthesize", json={"text": "One"})
            r2 = client.post("/api/v1/voice/synthesize", json={"text": "Two"})
            r3 = client.post("/api/v1/voice/synthesize", json={"text": "Three"})
            assert r1.status_code == 200
            assert r2.status_code == 200
            assert r3.status_code == 429
    finally:
        streaming.cleanup()


def test_voice_websocket_stream_and_auth() -> None:
    voice_rate_limiter.clear()
    settings = _test_settings(luna_dev_token="ws-secret")
    app = create_app(settings)
    stub = _StubVoiceProvider()
    streaming = AudioStreamingService()
    svc = VoiceService(settings=settings, provider=stub, streaming_service=streaming)
    app.dependency_overrides[get_voice_service_ws] = lambda: svc

    try:
        with TestClient(app) as client:
            with client.websocket_connect("/api/v1/voice/stream?token=ws-secret") as ws:
                ws.send_json({"type": "start", "speed": 1.0, "format": "mp3"})
                ws.send_json({"type": "text", "text": "Hello from LUNA stream."})
                ws.send_json({"type": "flush"})
                chunks = b""
                done = False
                while not done:
                    msg = ws.receive()
                    if "bytes" in msg and msg["bytes"]:
                        chunks += msg["bytes"]
                    elif "text" in msg and msg["text"]:
                        if '"done"' in msg["text"]:
                            done = True
                assert chunks == FAKE_MP3
                assert done is True
    finally:
        streaming.cleanup()
