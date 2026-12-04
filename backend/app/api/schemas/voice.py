"""Strongly typed Pydantic schemas for Voice Engine endpoints."""

from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, Field

from app.engines.voice.config import AudioFormatLiteral, ExpressionStyleLiteral


class VoiceStatusResponse(BaseModel):
    """Voice Engine readiness and Fish Audio voice metadata (never exposes secrets)."""

    status: Literal["ready", "unconfigured", "unavailable"]
    configured: bool
    provider: str
    model: str
    voice_id: str
    voice_title: str | None = None
    voice_state: str | None = None
    supports_streaming: bool = True
    supports_websocket: bool = True
    error: str | None = None


class VoiceSynthesizeRequest(BaseModel):
    """Request payload for POST /api/v1/voice/synthesize."""

    text: str = Field(..., min_length=1, max_length=2000)
    speed: float = Field(default=1.0, ge=0.7, le=1.5)
    volume: float = Field(default=0.0, ge=-10.0, le=10.0)
    format: AudioFormatLiteral = "mp3"
    stream: bool = False
    expression_style: ExpressionStyleLiteral = "natural"


class VoicePreviewRequest(BaseModel):
    """Optional overrides for POST /api/v1/voice/preview."""

    text: str | None = Field(default=None, max_length=500)
    speed: float = Field(default=1.0, ge=0.7, le=1.5)
    volume: float = Field(default=0.0, ge=-10.0, le=10.0)
    format: AudioFormatLiteral = "mp3"
    expression_style: ExpressionStyleLiteral = "natural"
