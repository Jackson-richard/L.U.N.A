"""Bounded temporary audio cache and streaming buffer lifecycle service."""

from __future__ import annotations

import hashlib
import shutil
import tempfile
import threading
import time
from collections import OrderedDict
from dataclasses import dataclass
from pathlib import Path

from app.engines.voice.config import AudioFormatLiteral
from app.engines.voice.provider import VoiceSynthesisResult


@dataclass
class _CacheEntry:
    file_path: Path
    content_type: str
    audio_format: AudioFormatLiteral
    provider: str
    model: str
    voice_id: str
    created_at: float


class AudioStreamingService:
    """Manages temporary synthesized audio artifacts with TTL, LRU eviction, and cleanup."""

    def __init__(self, max_items: int = 24, ttl_seconds: int = 600) -> None:
        self._max_items = max(1, max_items)
        self._ttl_seconds = max(10, ttl_seconds)
        self._temp_dir = Path(tempfile.mkdtemp(prefix="luna_voice_"))
        self._entries: OrderedDict[str, _CacheEntry] = OrderedDict()
        self._lock = threading.RLock()

    @staticmethod
    def build_cache_key(
        *,
        text: str,
        voice_id: str,
        model: str,
        audio_format: AudioFormatLiteral,
        speed: float,
        volume: float,
        temperature: float,
    ) -> str:
        raw = f"{voice_id}|{model}|{audio_format}|{speed:.2f}|{volume:.1f}|{temperature:.2f}|{text}"
        return hashlib.sha256(raw.encode("utf-8")).hexdigest()

    def _evict_expired_locked(self) -> None:
        now = time.monotonic()
        expired_keys = [
            key
            for key, entry in self._entries.items()
            if (now - entry.created_at) > self._ttl_seconds or not entry.file_path.exists()
        ]
        for key in expired_keys:
            entry = self._entries.pop(key, None)
            if entry and entry.file_path.exists():
                entry.file_path.unlink(missing_ok=True)

    def get_cached(self, key: str) -> VoiceSynthesisResult | None:
        with self._lock:
            self._evict_expired_locked()
            entry = self._entries.get(key)
            if not entry or not entry.file_path.exists():
                return None
            self._entries.move_to_end(key)
            audio_bytes = entry.file_path.read_bytes()
            return VoiceSynthesisResult(
                audio_bytes=audio_bytes,
                content_type=entry.content_type,
                audio_format=entry.audio_format,
                provider=entry.provider,
                model=entry.model,
                voice_id=entry.voice_id,
                ttfa_ms=0.0,
                total_ms=0.0,
                cache_hit=True,
            )

    def store(self, key: str, result: VoiceSynthesisResult) -> None:
        with self._lock:
            self._evict_expired_locked()
            self._temp_dir.mkdir(parents=True, exist_ok=True)
            file_path = self._temp_dir / f"{key[:32]}.{result.audio_format}"
            file_path.write_bytes(result.audio_bytes)
            self._entries[key] = _CacheEntry(
                file_path=file_path,
                content_type=result.content_type,
                audio_format=result.audio_format,
                provider=result.provider,
                model=result.model,
                voice_id=result.voice_id,
                created_at=time.monotonic(),
            )
            self._entries.move_to_end(key)

            while len(self._entries) > self._max_items:
                _, oldest = self._entries.popitem(last=False)
                oldest.file_path.unlink(missing_ok=True)

    def cleanup(self) -> None:
        """Delete all temporary audio files and clear the cache."""
        with self._lock:
            self._entries.clear()
            if self._temp_dir.exists():
                shutil.rmtree(self._temp_dir, ignore_errors=True)
