"""VoiceService orchestrating configuration, caching, and provider execution."""

from __future__ import annotations

from collections.abc import AsyncIterator

from app.core.config import Settings
from app.core.errors import LunaAppError
from app.engines.voice.config import (
    AudioFormatLiteral,
    ExpressionStyleLiteral,
    VoiceConfiguration,
    resolve_expression_params,
    sanitize_speech_text,
)
from app.engines.voice.fish_audio import FishAudioProvider
from app.engines.voice.provider import (
    VoiceProvider,
    VoiceProviderStatus,
    VoiceSynthesisRequest,
    VoiceSynthesisResult,
)
from app.engines.voice.streaming import AudioStreamingService


class VoiceService:
    """High-level Voice Engine coordinator for synthesis, preview, and streaming."""

    def __init__(
        self,
        settings: Settings,
        provider: VoiceProvider | None = None,
        streaming_service: AudioStreamingService | None = None,
    ) -> None:
        self._config = VoiceConfiguration.from_settings(settings)
        self._provider = provider or FishAudioProvider(self._config)
        self._streaming = streaming_service or AudioStreamingService(
            max_items=self._config.cache_max_items,
            ttl_seconds=self._config.cache_ttl_seconds,
        )

    @property
    def config(self) -> VoiceConfiguration:
        return self._config

    async def get_status(self) -> VoiceProviderStatus:
        return await self._provider.check_availability()

    def _prepare_request(
        self,
        *,
        text: str,
        speed: float = 1.0,
        volume: float = 0.0,
        audio_format: AudioFormatLiteral = "mp3",
        expression_style: ExpressionStyleLiteral = "natural",
    ) -> VoiceSynthesisRequest:
        cleaned = sanitize_speech_text(text, max_chars=self._config.max_text_chars)
        if not cleaned:
            raise LunaAppError(
                "No speakable text remained after sanitization.",
                code="VOICE_EMPTY_TEXT",
                status_code=422,
            )
        temperature, effective_speed = resolve_expression_params(expression_style, speed)
        return VoiceSynthesisRequest(
            text=cleaned,
            voice_id=self._config.voice_id,
            model=self._config.model,
            audio_format=audio_format,
            speed=effective_speed,
            volume=volume,
            temperature=temperature,
        )

    async def synthesize(
        self,
        *,
        text: str,
        speed: float = 1.0,
        volume: float = 0.0,
        audio_format: AudioFormatLiteral = "mp3",
        expression_style: ExpressionStyleLiteral = "natural",
    ) -> VoiceSynthesisResult:
        req = self._prepare_request(
            text=text,
            speed=speed,
            volume=volume,
            audio_format=audio_format,
            expression_style=expression_style,
        )
        cache_key = self._streaming.build_cache_key(
            text=req.text,
            voice_id=req.voice_id,
            model=req.model,
            audio_format=req.audio_format,
            speed=req.speed,
            volume=req.volume,
            temperature=req.temperature,
        )
        cached = self._streaming.get_cached(cache_key)
        if cached is not None:
            return cached

        result = await self._provider.synthesize(req)
        self._streaming.store(cache_key, result)
        return result

    def stream_synthesize(
        self,
        *,
        text: str,
        speed: float = 1.0,
        volume: float = 0.0,
        audio_format: AudioFormatLiteral = "mp3",
        expression_style: ExpressionStyleLiteral = "natural",
    ) -> AsyncIterator[bytes]:
        req = self._prepare_request(
            text=text,
            speed=speed,
            volume=volume,
            audio_format=audio_format,
            expression_style=expression_style,
        )
        return self._provider.stream_synthesize(req)

    def stream_websocket(
        self,
        text_chunks: AsyncIterator[str],
        *,
        speed: float = 1.0,
        volume: float = 0.0,
        audio_format: AudioFormatLiteral = "mp3",
        expression_style: ExpressionStyleLiteral = "natural",
    ) -> AsyncIterator[bytes]:
        temperature, effective_speed = resolve_expression_params(expression_style, speed)
        req = VoiceSynthesisRequest(
            text="",
            voice_id=self._config.voice_id,
            model=self._config.model,
            audio_format=audio_format,
            speed=effective_speed,
            volume=volume,
            temperature=temperature,
        )
        return self._provider.stream_websocket_tts(text_chunks, req)
