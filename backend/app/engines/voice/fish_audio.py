"""Fish Audio API provider implementing REST, HTTP streaming, and WebSocket TTS."""

from __future__ import annotations

import asyncio
import time
from collections.abc import AsyncIterator
from typing import Any

import httpx
import msgpack
import websockets

from app.core.errors import (
    VoiceAuthError,
    VoiceCreditExhaustedError,
    VoiceInvalidAudioError,
    VoiceNotConfiguredError,
    VoiceRateLimitError,
    VoiceTimeoutError,
    VoiceUpstreamError,
)
from app.core.logging import get_logger
from app.engines.voice.config import AudioFormatLiteral, VoiceConfiguration
from app.engines.voice.provider import (
    VoiceProviderStatus,
    VoiceSynthesisRequest,
    VoiceSynthesisResult,
)

logger = get_logger("luna.voice.fish_audio")

_CONTENT_TYPES: dict[AudioFormatLiteral, str] = {
    "mp3": "audio/mpeg",
    "wav": "audio/wav",
    "opus": "audio/ogg",
}


def validate_audio_bytes(data: bytes, audio_format: AudioFormatLiteral) -> None:
    """Verify non-empty audio bytes and basic container/frame signatures."""
    if not data or len(data) < 64:
        raise VoiceInvalidAudioError("Fish Audio returned empty or truncated audio data.")

    stripped = data.lstrip()
    if stripped.startswith(b"{") or stripped.startswith(b"<"):
        raise VoiceInvalidAudioError("Fish Audio returned non-audio content instead of audio.")

    if audio_format == "wav" and not data.startswith(b"RIFF"):
        raise VoiceInvalidAudioError("Invalid WAV header returned by Fish Audio.")
    if audio_format == "opus" and not data.startswith(b"OggS"):
        raise VoiceInvalidAudioError("Invalid Opus/Ogg header returned by Fish Audio.")
    if audio_format == "mp3":
        is_id3 = data.startswith(b"ID3")
        is_sync = len(data) >= 2 and data[0] == 0xFF and (data[1] & 0xE0) == 0xE0
        if not (is_id3 or is_sync):
            raise VoiceInvalidAudioError("Invalid MP3 header returned by Fish Audio.")


def _raise_for_status(status_code: int, body_text: str) -> None:
    if status_code in (401, 403):
        raise VoiceAuthError()
    if status_code == 402:
        raise VoiceCreditExhaustedError(
            "Fish Audio API credit exhausted for the configured model."
        )
    if status_code == 429:
        raise VoiceRateLimitError()
    if status_code >= 500:
        raise VoiceUpstreamError(f"Fish Audio service unavailable ({status_code}).")
    raise VoiceUpstreamError(
        f"Fish Audio request failed ({status_code}): {body_text[:180]}"
    )


def _build_tts_payload(
    req: VoiceSynthesisRequest,
    text_override: str | None = None,
) -> dict[str, Any]:
    return {
        "text": text_override if text_override is not None else req.text,
        "reference_id": req.voice_id,
        "temperature": req.temperature,
        "top_p": 0.7,
        "prosody": {
            "speed": req.speed,
            "volume": req.volume,
            "normalize_loudness": True,
        },
        "chunk_length": 200,
        "normalize": True,
        "format": req.audio_format,
        "sample_rate": 44100,
        "mp3_bitrate": 128,
        "latency": "balanced",
    }


class FishAudioProvider:
    """Async Fish Audio provider supporting REST and WebSocket TTS."""

    def __init__(
        self,
        config: VoiceConfiguration,
        http_client_factory: Any = None,
    ) -> None:
        self._config = config
        self._http_client_factory = http_client_factory
        self._shared_client: httpx.AsyncClient | None = None

    def _require_key(self) -> str:
        if not self._config.api_key:
            raise VoiceNotConfiguredError()
        return self._config.api_key

    def _get_pooled_client(self) -> tuple[httpx.AsyncClient, bool]:
        if self._http_client_factory is not None:
            return self._http_client_factory(), True
        if self._shared_client is None or self._shared_client.is_closed:
            self._shared_client = httpx.AsyncClient(
                timeout=self._config.timeout_seconds,
                limits=httpx.Limits(max_connections=20, max_keepalive_connections=10),
            )
        return self._shared_client, False

    async def aclose(self) -> None:
        if self._shared_client is not None and not self._shared_client.is_closed:
            await self._shared_client.aclose()
        self._shared_client = None

    def _headers(self, model: str) -> dict[str, str]:
        api_key = self._require_key()
        return {
            "Authorization": f"Bearer {api_key}",
            "Content-Type": "application/json",
            "model": model,
        }

    async def check_availability(self) -> VoiceProviderStatus:
        if not self._config.api_key:
            return VoiceProviderStatus(
                provider="fish_audio",
                configured=False,
                model=self._config.model,
                voice_id=self._config.voice_id,
                error="FISH_AUDIO_API_KEY is not configured.",
            )

        client, should_close = self._get_pooled_client()
        try:
            resp = await client.get(
                f"{self._config.base_url}/model/{self._config.voice_id}",
                headers={"Authorization": f"Bearer {self._config.api_key}"},
            )
            if resp.status_code == 200:
                meta = resp.json()
                return VoiceProviderStatus(
                    provider="fish_audio",
                    configured=True,
                    model=self._config.model,
                    voice_id=self._config.voice_id,
                    voice_title=meta.get("title"),
                    voice_state=meta.get("state"),
                )
            if resp.status_code in (401, 403):
                return VoiceProviderStatus(
                    provider="fish_audio",
                    configured=True,
                    model=self._config.model,
                    voice_id=self._config.voice_id,
                    error="Fish Audio API credentials rejected.",
                )
            return VoiceProviderStatus(
                provider="fish_audio",
                configured=True,
                model=self._config.model,
                voice_id=self._config.voice_id,
                error=f"Voice model check returned status {resp.status_code}.",
            )
        except httpx.TimeoutException:
            return VoiceProviderStatus(
                provider="fish_audio",
                configured=True,
                model=self._config.model,
                voice_id=self._config.voice_id,
                error="Timed out checking Fish Audio voice availability.",
            )
        except httpx.HTTPError as exc:
            return VoiceProviderStatus(
                provider="fish_audio",
                configured=True,
                model=self._config.model,
                voice_id=self._config.voice_id,
                error=f"Network error contacting Fish Audio: {type(exc).__name__}",
            )
        finally:
            if should_close:
                await client.aclose()

    async def synthesize(self, req: VoiceSynthesisRequest) -> VoiceSynthesisResult:
        started = time.perf_counter()
        headers = self._headers(req.model)
        payload = _build_tts_payload(req)

        client, should_close = self._get_pooled_client()
        try:
            resp = await client.post(
                f"{self._config.base_url}/v1/tts",
                headers=headers,
                json=payload,
            )
        except httpx.TimeoutException as exc:
            raise VoiceTimeoutError(self._config.timeout_seconds) from exc
        except httpx.HTTPError as exc:
            raise VoiceUpstreamError(f"Fish Audio connection failed: {type(exc).__name__}") from exc
        finally:
            if should_close:
                await client.aclose()

        if resp.status_code != 200:
            _raise_for_status(resp.status_code, resp.text)

        audio_bytes = resp.content
        validate_audio_bytes(audio_bytes, req.audio_format)
        total_ms = round((time.perf_counter() - started) * 1000, 2)

        logger.info(
            "Fish Audio synthesis succeeded",
            extra={
                "model": req.model,
                "voice_id": req.voice_id,
                "audio_format": req.audio_format,
                "bytes": len(audio_bytes),
                "total_ms": total_ms,
            },
        )

        return VoiceSynthesisResult(
            audio_bytes=audio_bytes,
            content_type=_CONTENT_TYPES[req.audio_format],
            audio_format=req.audio_format,
            provider="fish_audio",
            model=req.model,
            voice_id=req.voice_id,
            ttfa_ms=total_ms,
            total_ms=total_ms,
            cache_hit=False,
        )

    async def stream_synthesize(self, req: VoiceSynthesisRequest) -> AsyncIterator[bytes]:
        headers = self._headers(req.model)
        payload = _build_tts_payload(req)
        started = time.perf_counter()
        first_chunk_ms: float | None = None
        head_buffer = bytearray()
        validated = False

        client, should_close = self._get_pooled_client()
        try:
            async with client.stream(
                "POST",
                f"{self._config.base_url}/v1/tts",
                headers=headers,
                json=payload,
            ) as resp:
                if resp.status_code != 200:
                    body = await resp.aread()
                    _raise_for_status(resp.status_code, body.decode("utf-8", errors="ignore"))

                async for chunk in resp.aiter_bytes(chunk_size=4096):
                    if not chunk:
                        continue
                    if first_chunk_ms is None:
                        first_chunk_ms = round((time.perf_counter() - started) * 1000, 2)
                    if not validated:
                        head_buffer.extend(chunk)
                        if len(head_buffer) >= 64:
                            validate_audio_bytes(bytes(head_buffer), req.audio_format)
                            validated = True
                            yield bytes(head_buffer)
                            head_buffer.clear()
                    else:
                        yield chunk

            if not validated:
                validate_audio_bytes(bytes(head_buffer), req.audio_format)
                yield bytes(head_buffer)
        except httpx.TimeoutException as exc:
            raise VoiceTimeoutError(self._config.timeout_seconds) from exc
        except httpx.HTTPError as exc:
            raise VoiceUpstreamError(f"Fish Audio stream failed: {type(exc).__name__}") from exc
        finally:
            if should_close:
                await client.aclose()

    async def stream_websocket_tts(
        self,
        text_chunks: AsyncIterator[str],
        req: VoiceSynthesisRequest,
    ) -> AsyncIterator[bytes]:
        """Stream real-time audio chunks via Fish Audio MessagePack WebSocket."""
        api_key = self._require_key()
        headers = {
            "Authorization": f"Bearer {api_key}",
            "model": req.model,
        }
        emitted_audio = False

        try:
            async with websockets.connect(
                self._config.ws_url,
                additional_headers=headers,
                open_timeout=self._config.timeout_seconds,
                close_timeout=5,
            ) as ws:
                start_msg = {
                    "event": "start",
                    "request": _build_tts_payload(req, text_override=""),
                }
                await ws.send(msgpack.packb(start_msg, use_bin_type=True))

                async def _send_text() -> None:
                    async for text in text_chunks:
                        if text:
                            await ws.send(
                                msgpack.packb({"event": "text", "text": text}, use_bin_type=True)
                            )
                    await ws.send(msgpack.packb({"event": "flush"}, use_bin_type=True))
                    await ws.send(msgpack.packb({"event": "stop"}, use_bin_type=True))

                sender_task = asyncio.create_task(_send_text())
                try:
                    async for raw in ws:
                        if isinstance(raw, bytes):
                            event = msgpack.unpackb(raw, raw=False)
                            ev_type = event.get("event")
                            if ev_type == "audio" and event.get("audio"):
                                emitted_audio = True
                                yield bytes(event["audio"])
                            elif ev_type == "error":
                                msg = str(event.get("message") or "Fish Audio WebSocket error.")
                                raise VoiceUpstreamError(msg)
                            elif ev_type == "finish":
                                if event.get("reason") == "error":
                                    raise VoiceUpstreamError(
                                        str(event.get("message") or "Fish Audio stream failed.")
                                    )
                                break
                finally:
                    if not sender_task.done():
                        sender_task.cancel()
                    try:
                        await sender_task
                    except (asyncio.CancelledError, Exception):
                        pass

                if not emitted_audio:
                    raise VoiceInvalidAudioError("Fish Audio WebSocket returned no audio frames.")
        except asyncio.TimeoutError as exc:
            raise VoiceTimeoutError(self._config.timeout_seconds) from exc
        except Exception as exc:
            if isinstance(
                exc,
                (
                    VoiceTimeoutError,
                    VoiceNotConfiguredError,
                    VoiceAuthError,
                    VoiceCreditExhaustedError,
                    VoiceRateLimitError,
                    VoiceInvalidAudioError,
                    VoiceUpstreamError,
                ),
            ):
                raise
            response_obj = getattr(exc, "response", None)
            status_code = getattr(response_obj, "status_code", None)
            if isinstance(status_code, int):
                _raise_for_status(status_code, str(exc))
            raise VoiceUpstreamError(f"Fish Audio WebSocket failed: {type(exc).__name__}") from exc
