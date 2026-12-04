"""Voice Engine configuration and speech text sanitization."""

from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Literal

from app.core.config import Settings

AudioFormatLiteral = Literal["mp3", "wav", "opus"]
ExpressionStyleLiteral = Literal["natural", "encouraging", "humorous", "serious", "calm"]

_CODE_FENCE_RE = re.compile(r"```[\s\S]*?```", re.MULTILINE)
_INLINE_CODE_RE = re.compile(r"`([^`]+)`")
_MD_LINK_RE = re.compile(r"\[([^\]]+)\]\([^)]+\)")
_MD_HEADING_RE = re.compile(r"^\s{0,3}#{1,6}\s+", re.MULTILINE)
_MD_BULLET_RE = re.compile(r"^\s*[-*•]\s+", re.MULTILINE)
_MD_EMPHASIS_RE = re.compile(r"[*_~]+")
_MULTISPACE_RE = re.compile(r"\s{2,}")


@dataclass(frozen=True)
class VoiceConfiguration:
    """Resolved Fish Audio and speech-delivery configuration."""

    api_key: str | None
    voice_id: str
    model: str
    base_url: str
    ws_url: str
    timeout_seconds: float
    max_text_chars: int
    cache_max_items: int
    cache_ttl_seconds: int

    @classmethod
    def from_settings(cls, settings: Settings) -> VoiceConfiguration:
        return cls(
            api_key=(settings.fish_audio_api_key or "").strip() or None,
            voice_id=settings.fish_audio_voice_id.strip(),
            model=settings.fish_audio_model.strip(),
            base_url=settings.fish_audio_base_url.rstrip("/"),
            ws_url=settings.fish_audio_ws_url,
            timeout_seconds=settings.fish_audio_timeout_seconds,
            max_text_chars=settings.fish_audio_max_text_chars,
            cache_max_items=settings.voice_cache_max_items,
            cache_ttl_seconds=settings.voice_cache_ttl_seconds,
        )


def resolve_expression_params(
    style: ExpressionStyleLiteral,
    speed: float,
) -> tuple[float, float]:
    """Return (temperature, effective_speed) supported by Fish Audio TTSRequest."""
    if style == "serious":
        return 0.55, max(0.7, min(1.5, speed * 0.96))
    if style == "calm":
        return 0.60, max(0.7, min(1.5, speed * 0.94))
    if style == "humorous":
        return 0.82, max(0.7, min(1.5, speed * 1.03))
    if style == "encouraging":
        return 0.75, speed
    return 0.70, speed


def sanitize_speech_text(raw_text: str, max_chars: int = 800) -> str:
    """Clean Markdown, code blocks, and raw formatting for natural spoken delivery."""
    cleaned = _CODE_FENCE_RE.sub(" ", raw_text)
    cleaned = _INLINE_CODE_RE.sub(r"\1", cleaned)
    cleaned = _MD_LINK_RE.sub(r"\1", cleaned)
    cleaned = _MD_HEADING_RE.sub("", cleaned)
    cleaned = _MD_BULLET_RE.sub("", cleaned)
    cleaned = _MD_EMPHASIS_RE.sub("", cleaned)
    cleaned = cleaned.replace("\r\n", "\n")
    cleaned = re.sub(r"\n{2,}", ". ", cleaned)
    cleaned = cleaned.replace("\n", ", ")
    cleaned = _MULTISPACE_RE.sub(" ", cleaned).strip()

    if len(cleaned) > max_chars:
        truncated = cleaned[:max_chars].rsplit(" ", 1)[0].strip()
        cleaned = (truncated or cleaned[:max_chars]).rstrip(".,;:") + "."
    return cleaned
