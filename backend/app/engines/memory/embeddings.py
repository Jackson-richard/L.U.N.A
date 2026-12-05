"""Gemini embedding generation with SHA-256 caching, batching, and cosine helpers."""

from __future__ import annotations

import asyncio
import hashlib
import math
import re
from collections import OrderedDict

from google import genai
from google.genai import errors as genai_errors
from google.genai import types

from app.core.config import Settings
from app.core.errors import MemoryServiceNotConfiguredError, MemoryUpstreamError


def cosine_similarity(vec_a: list[float], vec_b: list[float]) -> float:
    """Compute cosine similarity between two equal-length float vectors."""
    if not vec_a or not vec_b or len(vec_a) != len(vec_b):
        return 0.0
    dot = 0.0
    norm_a = 0.0
    norm_b = 0.0
    for a, b in zip(vec_a, vec_b, strict=True):
        dot += a * b
        norm_a += a * a
        norm_b += b * b
    if norm_a <= 0.0 or norm_b <= 0.0:
        return 0.0
    return max(-1.0, min(1.0, dot / (math.sqrt(norm_a) * math.sqrt(norm_b))))


def format_pgvector_literal(embedding: list[float]) -> str:
    """Serialize a vector as a pgvector literal string '[v1,v2,...]'."""
    return "[" + ",".join(f"{v:.8f}" for v in embedding) + "]"


class EmbeddingService:
    """Generates normalized embeddings via Gemini with caching and retries."""

    _cache: OrderedDict[str, list[float]] = OrderedDict()
    _MAX_CACHE_ITEMS = 256

    def __init__(self, settings: Settings, client: genai.Client | None = None) -> None:
        self.settings = settings
        self._client = client

    @property
    def is_configured(self) -> bool:
        return bool((self.settings.gemini_api_key or "").strip())

    def _get_client(self) -> genai.Client:
        if self._client is not None:
            return self._client
        api_key = (self.settings.gemini_api_key or "").strip()
        if not api_key:
            raise MemoryServiceNotConfiguredError("GEMINI_API_KEY is missing for embeddings.")
        self._client = genai.Client(api_key=api_key)
        return self._client

    def _cache_key(self, text: str) -> str:
        normalized = re.sub(r"\s+", " ", text.strip().lower())
        raw = (
            f"{self.settings.gemini_embedding_model}:"
            f"{self.settings.gemini_embedding_dimensions}:"
            f"{normalized}"
        )
        return hashlib.sha256(raw.encode("utf-8")).hexdigest()

    def _remember_cached(self, key: str, vector: list[float]) -> None:
        if key in self._cache:
            self._cache.move_to_end(key)
        self._cache[key] = vector
        while len(self._cache) > self._MAX_CACHE_ITEMS:
            self._cache.popitem(last=False)

    async def embed_text(self, text: str) -> list[float]:
        """Generate or return a cached embedding vector for a single text string."""
        results = await self.embed_texts([text])
        return results[0]

    async def embed_texts(self, texts: list[str]) -> list[list[float]]:
        """Generate or return cached embeddings for a batch of texts."""
        if not texts:
            return []

        results: dict[int, list[float]] = {}
        missing_indices: list[int] = []
        missing_texts: list[str] = []

        for idx, raw in enumerate(texts):
            cleaned = re.sub(r"\s+", " ", raw.strip())[:4000]
            if not cleaned:
                raise MemoryUpstreamError("Cannot compute embedding for empty content.")
            key = self._cache_key(cleaned)
            cached = self._cache.get(key)
            if cached is not None:
                self._cache.move_to_end(key)
                results[idx] = cached
            else:
                missing_indices.append(idx)
                missing_texts.append(cleaned)

        if missing_texts:
            fetched = await self._call_embed_api(missing_texts)
            for idx, vec, raw_text in zip(missing_indices, fetched, missing_texts, strict=True):
                self._remember_cached(self._cache_key(raw_text), vec)
                results[idx] = vec

        return [results[i] for i in range(len(texts))]

    async def _call_embed_api(self, texts: list[str]) -> list[list[float]]:
        client = self._get_client()
        dims = self.settings.gemini_embedding_dimensions
        model = self.settings.gemini_embedding_model
        timeout = max(5.0, min(self.settings.gemini_timeout_seconds, 25.0))
        max_attempts = 1 + max(0, self.settings.gemini_max_retries)

        last_err: Exception | None = None
        for attempt in range(max_attempts):
            try:
                config = types.EmbedContentConfig(output_dimensionality=dims)
                response = await asyncio.wait_for(
                    client.aio.models.embed_content(
                        model=model,
                        contents=texts if len(texts) > 1 else texts[0],
                        config=config,
                    ),
                    timeout=timeout,
                )
                embeddings = getattr(response, "embeddings", None) or []
                vectors: list[list[float]] = []
                for item in embeddings:
                    vals = list(getattr(item, "values", None) or [])
                    if len(vals) != dims:
                        raise MemoryUpstreamError(
                            f"Embedding dimension mismatch: expected {dims}, got {len(vals)}."
                        )
                    vectors.append([float(x) for x in vals])
                if len(vectors) != len(texts):
                    raise MemoryUpstreamError(
                        f"Expected {len(texts)} embeddings from Gemini, got {len(vectors)}."
                    )
                return vectors
            except genai_errors.APIError as exc:
                last_err = exc
                status_code = getattr(exc, "code", None)
                if status_code == 429:
                    if attempt + 1 < max_attempts:
                        await asyncio.sleep(0.8 * (attempt + 1))
                        continue
                    raise MemoryUpstreamError(
                        "Gemini embedding rate limit exceeded.", status_code=429
                    ) from exc
                if status_code in {500, 502, 503, 504} and attempt + 1 < max_attempts:
                    await asyncio.sleep(0.5 * (attempt + 1))
                    continue
                raise MemoryUpstreamError(
                    f"Gemini embedding request failed ({status_code or 'APIError'})."
                ) from exc
            except asyncio.TimeoutError as exc:
                last_err = exc
                if attempt + 1 < max_attempts:
                    continue
                raise MemoryUpstreamError(
                    "Gemini embedding request timed out.", status_code=504
                ) from exc

        raise MemoryUpstreamError(f"Embedding failed: {last_err}")
