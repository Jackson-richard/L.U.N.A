"""Abstract VoiceProvider protocol and result structures."""

from __future__ import annotations

from collections.abc import AsyncIterator
from dataclasses import dataclass
from typing import Protocol

from app.engines.voice.config import AudioFormatLiteral


@dataclass(frozen=True)
class VoiceSynthesisRequest:
    """Normalized synthesis parameters passed to a VoiceProvider."""

    text: str
    voice_id: str
    model: str
    audio_format: AudioFormatLiteral = "mp3"
    speed: float = 1.0
    volume: float = 0.0
    temperature: float = 0.7


@dataclass(frozen=True)
class VoiceSynthesisResult:
    """Completed audio payload returned by a VoiceProvider."""

    audio_bytes: bytes
    content_type: str
    audio_format: AudioFormatLiteral
    provider: str
    model: str
    voice_id: str
    ttfa_ms: float
    total_ms: float
    cache_hit: bool = False


@dataclass(frozen=True)
class VoiceProviderStatus:
    """Availability metadata for the configured voice provider."""

    provider: str
    configured: bool
    model: str
    voice_id: str
    voice_title: str | None = None
    voice_state: str | None = None
    supports_streaming: bool = True
    supports_websocket: bool = True
    error: str | None = None


class VoiceProvider(Protocol):
    """Modular speech synthesis provider contract."""

    async def check_availability(self) -> VoiceProviderStatus:
        """Check credentials and custom voice availability without exposing secrets."""

    async def synthesize(self, req: VoiceSynthesisRequest) -> VoiceSynthesisResult:
        """Synthesize complete audio bytes for a validated spoken text payload."""

    def stream_synthesize(self, req: VoiceSynthesisRequest) -> AsyncIterator[bytes]:
        """Stream synthesized audio chunks via REST streaming."""

    def stream_websocket_tts(
        self,
        text_chunks: AsyncIterator[str],
        req: VoiceSynthesisRequest,
    ) -> AsyncIterator[bytes]:
        """Stream real-time audio chunks over WebSocket from incoming text chunks."""
