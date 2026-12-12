"""Versioned Voice Engine API endpoints (REST synthesis, streaming, preview, WebSocket)."""

from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator
from typing import Annotated, Any

from fastapi import APIRouter, Depends, Request, Response, WebSocket, WebSocketDisconnect
from fastapi.responses import StreamingResponse

from app.api.schemas.voice import (
    VoicePreviewRequest,
    VoiceStatusResponse,
    VoiceSynthesizeRequest,
)
from app.core.config import Settings, get_settings
from app.core.errors import LunaAppError, VoiceNotConfiguredError
from app.core.logging import get_logger
from app.core.security import (
    enforce_voice_rate_limit,
    verify_dev_access,
    verify_ws_dev_token,
    voice_rate_limiter,
)
from app.engines.voice.config import (
    AudioFormatLiteral,
    ExpressionStyleLiteral,
    sanitize_speech_text,
)
from app.engines.voice.service import VoiceService
from app.engines.voice.streaming import AudioStreamingService

logger = get_logger("luna.api.voice")
router = APIRouter(prefix="/voice", tags=["voice"])

_CONTENT_TYPES: dict[AudioFormatLiteral, str] = {
    "mp3": "audio/mpeg",
    "wav": "audio/wav",
    "opus": "audio/ogg",
}

_DEFAULT_PREVIEW_TEXT = (
    "Hey there, I'm LUNA. Everything is lined up whenever you want to talk through your day."
)


def _get_shared_streaming(app: Any, settings: Settings) -> AudioStreamingService:
    streaming = getattr(app.state, "voice_streaming_service", None)
    if streaming is None:
        streaming = AudioStreamingService(
            max_items=settings.voice_cache_max_items,
            ttl_seconds=settings.voice_cache_ttl_seconds,
        )
        app.state.voice_streaming_service = streaming
    return streaming


def get_voice_service(
    request: Request,
    settings: Annotated[Settings, Depends(get_settings)],
) -> VoiceService:
    """Dependency returning a configured VoiceService backed by shared temp cache."""
    streaming = _get_shared_streaming(request.app, settings)
    return VoiceService(settings=settings, streaming_service=streaming)


def get_voice_service_ws(
    websocket: WebSocket,
    settings: Annotated[Settings, Depends(get_settings)],
) -> VoiceService:
    """Dependency returning a configured VoiceService for WebSocket endpoints."""
    streaming = _get_shared_streaming(websocket.app, settings)
    return VoiceService(settings=settings, streaming_service=streaming)


@router.get(
    "/status",
    response_model=VoiceStatusResponse,
    dependencies=[Depends(verify_dev_access), Depends(enforce_voice_rate_limit)],
    summary="Voice Engine readiness and custom Fish Audio voice status",
)
async def get_voice_status(
    service: Annotated[VoiceService, Depends(get_voice_service)],
) -> VoiceStatusResponse:
    """Inspect Fish Audio configuration and custom voice availability without secrets."""
    provider_status = await service.get_status()
    if not provider_status.configured:
        state = "unconfigured"
    elif provider_status.error:
        state = "unavailable"
    else:
        state = "ready"

    return VoiceStatusResponse(
        status=state,
        configured=provider_status.configured,
        provider=provider_status.provider,
        model=provider_status.model,
        voice_id=provider_status.voice_id,
        voice_title=provider_status.voice_title,
        voice_state=provider_status.voice_state,
        supports_streaming=provider_status.supports_streaming,
        supports_websocket=provider_status.supports_websocket,
        error=provider_status.error,
    )


@router.post(
    "/synthesize",
    dependencies=[Depends(verify_dev_access), Depends(enforce_voice_rate_limit)],
    summary="Synthesize spoken audio using Fish Audio custom voice",
)
async def synthesize_voice(
    body: VoiceSynthesizeRequest,
    service: Annotated[VoiceService, Depends(get_voice_service)],
) -> Response:
    """Generate MP3/WAV/Opus speech audio (buffered or streaming) via Fish Audio."""
    if body.stream:
        if not (service.config.api_key or "").strip():
            raise VoiceNotConfiguredError()
        stream_iter = service.stream_synthesize(
            text=body.text,
            speed=body.speed,
            volume=body.volume,
            audio_format=body.format,
            expression_style=body.expression_style,
        )
        return StreamingResponse(
            stream_iter,
            media_type=_CONTENT_TYPES[body.format],
            headers={
                "Cache-Control": "no-store",
                "X-Voice-Provider": "fish_audio",
                "X-Voice-Model": service.config.model,
                "X-Voice-Id": service.config.voice_id,
            },
        )

    result = await service.synthesize(
        text=body.text,
        speed=body.speed,
        volume=body.volume,
        audio_format=body.format,
        expression_style=body.expression_style,
    )
    return Response(
        content=result.audio_bytes,
        media_type=result.content_type,
        headers={
            "Cache-Control": "no-store",
            "X-Voice-Provider": result.provider,
            "X-Voice-Model": result.model,
            "X-Voice-Id": result.voice_id,
            "X-Voice-Cache-Hit": str(result.cache_hit).lower(),
            "X-Voice-TTFA-Ms": str(result.ttfa_ms),
            "X-Voice-Total-Ms": str(result.total_ms),
        },
    )


@router.post(
    "/preview",
    dependencies=[Depends(verify_dev_access), Depends(enforce_voice_rate_limit)],
    summary="Synthesize a short LUNA voice preview clip",
)
async def preview_voice(
    service: Annotated[VoiceService, Depends(get_voice_service)],
    body: VoicePreviewRequest | None = None,
) -> Response:
    """Synthesize LUNA's voice preview for mobile Voice Settings verification."""
    req = body or VoicePreviewRequest()
    preview_text = (req.text or "").strip() or _DEFAULT_PREVIEW_TEXT
    result = await service.synthesize(
        text=preview_text,
        speed=req.speed,
        volume=req.volume,
        audio_format=req.format,
        expression_style=req.expression_style,
    )
    return Response(
        content=result.audio_bytes,
        media_type=result.content_type,
        headers={
            "Cache-Control": "no-store",
            "X-Voice-Provider": result.provider,
            "X-Voice-Model": result.model,
            "X-Voice-Id": result.voice_id,
        },
    )


@router.websocket("/stream")
async def stream_voice_websocket(
    websocket: WebSocket,
    settings: Annotated[Settings, Depends(get_settings)],
    service: Annotated[VoiceService, Depends(get_voice_service_ws)],
) -> None:
    """Stream real-time Fish Audio TTS chunks over an authenticated client WebSocket."""
    token = websocket.headers.get("x-luna-token") or websocket.query_params.get("token")
    authorization = websocket.headers.get("authorization")
    if not await verify_ws_dev_token(settings, token, authorization):
        await websocket.close(code=1008)
        return

    client_ip = websocket.client.host if websocket.client else "unknown"
    try:
        voice_rate_limiter.check(
            key=f"voice:{client_ip}",
            max_requests=settings.voice_rate_limit_requests,
            window_seconds=settings.voice_rate_limit_window_seconds,
        )
    except LunaAppError:
        await websocket.close(code=1008)
        return

    await websocket.accept()
    text_queue: asyncio.Queue[str | None] = asyncio.Queue()

    async def _text_iter() -> AsyncIterator[str]:
        while True:
            chunk = await text_queue.get()
            if chunk is None:
                break
            yield chunk

    try:
        init_msg = await websocket.receive_json()
        if not isinstance(init_msg, dict):
            await websocket.send_json(
                {"type": "error", "code": "VALIDATION_ERROR", "message": "Expected JSON object."}
            )
            return

        speed = max(0.7, min(1.5, float(init_msg.get("speed", 1.0))))
        volume = max(-10.0, min(10.0, float(init_msg.get("volume", 0.0))))
        audio_format: AudioFormatLiteral = init_msg.get("format", "mp3")
        if audio_format not in ("mp3", "wav", "opus"):
            audio_format = "mp3"
        expression_style: ExpressionStyleLiteral = init_msg.get("expression_style", "natural")
        if expression_style not in ("natural", "encouraging", "humorous", "serious", "calm"):
            expression_style = "natural"

        max_chars = service.config.max_text_chars
        total_chars = 0

        def _sanitize_chunk(raw_chunk: object) -> str:
            nonlocal total_chars
            remaining = max_chars - total_chars
            if remaining <= 0:
                return ""
            cleaned = sanitize_speech_text(str(raw_chunk or ""), max_chars=remaining)
            total_chars += len(cleaned)
            return cleaned

        msg_type = init_msg.get("type", "start")
        if msg_type == "synthesize":
            initial_text = _sanitize_chunk(init_msg.get("text"))
            if not initial_text:
                await websocket.send_json({"type": "done"})
                return
            await text_queue.put(initial_text)
            await text_queue.put(None)
        else:
            initial_text = _sanitize_chunk(init_msg.get("text"))
            if initial_text:
                await text_queue.put(initial_text)

            async def _pump_incoming() -> None:
                try:
                    while True:
                        payload = await websocket.receive_json()
                        if not isinstance(payload, dict):
                            continue
                        kind = payload.get("type")
                        if kind == "text" and payload.get("text"):
                            cleaned = _sanitize_chunk(payload["text"])
                            if cleaned:
                                await text_queue.put(cleaned)
                        elif kind in ("flush", "stop"):
                            break
                except WebSocketDisconnect:
                    pass
                finally:
                    await text_queue.put(None)

            pump_task = asyncio.create_task(_pump_incoming())
            try:
                async for audio_chunk in service.stream_websocket(
                    _text_iter(),
                    speed=speed,
                    volume=volume,
                    audio_format=audio_format,
                    expression_style=expression_style,
                ):
                    await websocket.send_bytes(audio_chunk)
                await websocket.send_json({"type": "done"})
            finally:
                if not pump_task.done():
                    pump_task.cancel()
                try:
                    await pump_task
                except (asyncio.CancelledError, WebSocketDisconnect):
                    pass
            return

        async for audio_chunk in service.stream_websocket(
            _text_iter(),
            speed=speed,
            volume=volume,
            audio_format=audio_format,
            expression_style=expression_style,
        ):
            await websocket.send_bytes(audio_chunk)
        await websocket.send_json({"type": "done"})
    except WebSocketDisconnect:
        logger.info("Voice WebSocket client disconnected")
    except LunaAppError as exc:
        try:
            await websocket.send_json({"type": "error", "code": exc.code, "message": exc.message})
        except Exception:
            pass
    except Exception as exc:
        logger.warning(
            "Voice WebSocket stream ended with error",
            extra={"error": type(exc).__name__},
        )
        try:
            await websocket.send_json(
                {
                    "type": "error",
                    "code": "VOICE_STREAM_ERROR",
                    "message": "Voice stream interrupted.",
                }
            )
        except Exception:
            pass
