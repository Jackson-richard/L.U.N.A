"""Live integration checks for Gemini Embeddings, Extraction, and Supabase Auth."""

from __future__ import annotations

import asyncio
import os
from pathlib import Path

import httpx
import pytest
from dotenv import load_dotenv

from app.core.auth import clear_auth_cache_for_testing, verify_supabase_token
from app.core.config import Settings
from app.core.errors import UnauthorizedError
from app.engines.memory.classifier import MemoryClassifier
from app.engines.memory.embeddings import EmbeddingService, cosine_similarity
from app.engines.memory.extractor import MemoryExtractor
from app.engines.memory.service import MemoryEngineService

load_dotenv(Path(__file__).resolve().parents[1] / ".env")


def _live_settings() -> Settings:
    return Settings(
        luna_env="test",
        gemini_api_key=os.getenv("GEMINI_API_KEY"),
        gemini_embedding_model=os.getenv("GEMINI_EMBEDDING_MODEL", "gemini-embedding-001"),
        gemini_embedding_dimensions=int(os.getenv("GEMINI_EMBEDDING_DIMENSIONS", "768")),
        supabase_url=os.getenv("SUPABASE_URL"),
        supabase_secret_key=os.getenv("SUPABASE_SECRET_KEY"),
        supabase_publishable_key=os.getenv("SUPABASE_PUBLISHABLE_KEY"),
    )


def test_live_gemini_embeddings_and_extractor() -> None:
    settings = _live_settings()
    if not (settings.gemini_api_key or "").strip():
        pytest.skip("GEMINI_API_KEY not configured")

    async def _run() -> None:
        emb = EmbeddingService(settings=settings)
        vectors = await emb.embed_texts(
            [
                "User prefers studying mathematics in the early morning",
                "User likes math practice around 7 AM",
                "User enjoys filter coffee in Chennai",
            ]
        )
        assert len(vectors) == 3
        assert len(vectors[0]) == settings.gemini_embedding_dimensions
        sim_related = cosine_similarity(vectors[0], vectors[1])
        sim_unrelated = cosine_similarity(vectors[0], vectors[2])
        assert sim_related > sim_unrelated

        extractor = MemoryExtractor(settings=settings, classifier=MemoryClassifier())
        candidates, _ = await extractor.extract_from_interaction(
            user_text=(
                "Remember that I always prefer concise English replies and "
                "morning study reminders at 7 AM."
            ),
        )
        assert len(candidates) >= 1
        assert any(
            c.category in {"PREFERENCE", "INSTRUCTION", "PROCEDURAL"} for c in candidates
        )

        secret_candidates, _ = await extractor.extract_from_interaction(
            user_text=(
                "My password is SuperSecretPassword1234 and api key is "
                "sk-proj-abcdefghijklmnopqrstuvwxyz123456"
            ),
        )
        assert secret_candidates == []

    asyncio.run(_run())


def test_live_supabase_auth_and_schema_probe() -> None:
    settings = _live_settings()
    if not settings.is_supabase_configured or not settings.effective_supabase_secret_key:
        pytest.skip("Supabase live credentials not configured")

    async def _run() -> None:
        clear_auth_cache_for_testing()
        service = MemoryEngineService(settings=settings)
        status_info = await service.get_health_status()
        assert status_info["supabase_configured"] is True

        # Verify forged token is strictly rejected by live Supabase Auth
        with pytest.raises(UnauthorizedError):
            await verify_supabase_token("forged.invalid.jwt", settings)

        # Create temp test user via Admin API, sign in, verify JWT, and delete cleanly
        email = f"luna-live-{os.getpid()}@example.com"
        password = "LunaLiveTest!2026#Verify"
        base = settings.supabase_url.rstrip("/")  # type: ignore[union-attr]
        sec = settings.effective_supabase_secret_key or ""
        pub = settings.effective_supabase_api_key or ""
        created_user_id: str | None = None

        async with httpx.AsyncClient(timeout=15.0) as client:
            try:
                create_resp = await client.post(
                    f"{base}/auth/v1/admin/users",
                    headers={"apikey": sec, "Authorization": f"Bearer {sec}"},
                    json={"email": email, "password": password, "email_confirm": True},
                )
                assert create_resp.status_code in (200, 201), create_resp.text
                created_user_id = create_resp.json()["id"]

                login_resp = await client.post(
                    f"{base}/auth/v1/token?grant_type=password",
                    headers={"apikey": pub, "Content-Type": "application/json"},
                    json={"email": email, "password": password},
                )
                assert login_resp.status_code == 200, login_resp.text
                access_token = login_resp.json()["access_token"]

                verified = await verify_supabase_token(
                    access_token, settings, http_client=client
                )
                assert verified.user_id == created_user_id
                assert verified.email == email
            finally:
                if created_user_id:
                    await client.delete(
                        f"{base}/auth/v1/admin/users/{created_user_id}",
                        headers={"apikey": sec, "Authorization": f"Bearer {sec}"},
                    )

    asyncio.run(_run())
