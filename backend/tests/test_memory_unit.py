"""Comprehensive unit & API tests for Phase 6 Memory Engine, Auth, Privacy, and Tools."""

from __future__ import annotations

import asyncio
from datetime import datetime, timezone
from typing import Any

import pytest
from fastapi.testclient import TestClient

from app.api.schemas.cognitive import (
    ContextSnapshot,
    DailyProgressSnapshot,
    PreferencesSnapshot,
)
from app.core.auth import AuthenticatedUser, clear_auth_cache_for_testing
from app.core.config import Settings
from app.core.errors import (
    CognitiveInvalidResponseError,
    MemoryNotFoundError,
    MemoryPrivacyBlockedError,
)
from app.core.security import memory_rate_limiter
from app.engines.cognitive.context_builder import build_context_block
from app.engines.cognitive.tools import validate_tool_call
from app.engines.memory.classifier import MemoryClassifier
from app.engines.memory.conflict_resolver import ConflictResolver
from app.engines.memory.context_builder import MemoryContextBuilder
from app.engines.memory.embeddings import cosine_similarity
from app.engines.memory.models import (
    MemoryDeletionRecord,
    MemoryPreferencesRecord,
    MemoryRecord,
    ScoredMemoryRecord,
    compute_memory_content_hash,
)
from app.engines.memory.privacy import MemoryPrivacyManager
from app.engines.memory.ranker import MemoryRanker
from app.engines.memory.service import MemoryEngineService
from app.main import app


class FakeEmbeddings:
    is_configured = True

    def _vector_for(self, text: str) -> list[float]:
        lower = text.lower()
        v = [0.0] * 768
        if any(w in lower for w in ("morning", "8am", "wake", "briefing", "night", "evening")):
            v[0] = 0.9
        if any(w in lower for w in ("tamil", "tanglish", "language", "english")):
            v[1] = 0.9
        if any(w in lower for w in ("coffee", "espresso", "tea")):
            v[2] = 0.9
        if any(w in lower for w in ("exam", "study", "goal", "learn", "ml")):
            v[3] = 0.9
        if sum(v) == 0:
            v[4] = 1.0
        return v

    async def embed_text(self, text: str) -> list[float]:
        return self._vector_for(text)

    async def embed_texts(self, texts: list[str]) -> list[list[float]]:
        return [self._vector_for(t) for t in texts]


class FakeMemoryRepo:
    def __init__(self, schema_ready: bool = True) -> None:
        self.schema_ready = schema_ready
        self.memories: dict[str, MemoryRecord] = {}
        self.embeddings: dict[str, list[float]] = {}
        self.sources: list[dict[str, Any]] = []
        self.prefs: dict[str, MemoryPreferencesRecord] = {}
        self.deletions: list[dict[str, Any]] = []
        self._counter = 0

    async def probe_schema(self) -> tuple[bool, str | None]:
        return self.schema_ready, None if self.schema_ready else "Schema missing"

    async def list_memories(
        self,
        user: AuthenticatedUser,
        *,
        category: Any = None,
        status_filter: str | None = "active",
        pinned_only: bool = False,
        search_query: str | None = None,
        limit: int = 50,
        offset: int = 0,
    ) -> list[MemoryRecord]:
        rows = [m for m in self.memories.values() if m.user_id == user.user_id]
        if status_filter:
            rows = [m for m in rows if m.status == status_filter]
        else:
            rows = [m for m in rows if m.status != "deleted"]
        if category:
            rows = [m for m in rows if m.category == category]
        if pinned_only:
            rows = [m for m in rows if m.pinned]
        if search_query:
            q = search_query.lower()
            rows = [m for m in rows if q in m.title.lower() or q in m.content.lower()]
        rows.sort(key=lambda m: (m.pinned, m.updated_at), reverse=True)
        return rows[offset : offset + limit]

    async def get_memory_by_id(
        self, user: AuthenticatedUser, memory_id: str
    ) -> MemoryRecord | None:
        mem = self.memories.get(memory_id)
        if not mem or mem.user_id != user.user_id:
            return None
        return mem

    async def find_by_content_hash(
        self, user: AuthenticatedUser, content_hash: str
    ) -> MemoryRecord | None:
        for mem in self.memories.values():
            if (
                mem.user_id == user.user_id
                and mem.status == "active"
                and mem.content_hash == content_hash
            ):
                return mem
        return None

    async def create_memory(self, user: AuthenticatedUser, **kwargs: Any) -> MemoryRecord:
        self._counter += 1
        now = datetime.now(timezone.utc).isoformat()
        mem = MemoryRecord(
            id=f"mem-{self._counter}",
            user_id=user.user_id,
            category=kwargs["category"],
            title=kwargs["title"],
            content=kwargs["content"],
            summary=kwargs.get("summary"),
            tags=kwargs.get("tags", []),
            importance=kwargs["importance"],
            confidence=kwargs["confidence"],
            source_type=kwargs["source_type"],
            source_conversation_id=kwargs.get("source_conversation_id"),
            pinned=kwargs.get("pinned", False),
            status="active",
            expires_at=kwargs.get("expires_at"),
            content_hash=kwargs["content_hash"],
            metadata=kwargs.get("metadata") or {},
            created_at=now,
            updated_at=now,
        )
        self.memories[mem.id] = mem
        return mem

    async def update_memory(
        self, user: AuthenticatedUser, memory_id: str, patch: dict[str, Any]
    ) -> MemoryRecord:
        mem = await self.get_memory_by_id(user, memory_id)
        if not mem:
            raise MemoryNotFoundError(memory_id)
        updated = mem.model_copy(
            update={**patch, "updated_at": datetime.now(timezone.utc).isoformat()}
        )
        self.memories[memory_id] = updated
        return updated

    async def upsert_embedding(
        self, user: AuthenticatedUser, *, memory_id: str, embedding: list[float], **_kw: Any
    ) -> None:
        self.embeddings[memory_id] = embedding

    async def add_source(self, user: AuthenticatedUser, **kwargs: Any) -> None:
        self.sources.append({"user_id": user.user_id, **kwargs})

    async def match_memories(
        self,
        user: AuthenticatedUser,
        *,
        query_embedding: list[float],
        match_count: int = 15,
        categories: Any = None,
        min_similarity: float = 0.25,
        include_archived: bool = False,
    ) -> list[ScoredMemoryRecord]:
        scored: list[ScoredMemoryRecord] = []
        for mem in self.memories.values():
            if mem.user_id != user.user_id:
                continue
            if mem.status in {"superseded", "deleted"}:
                continue
            if mem.status == "archived" and not include_archived:
                continue
            if categories and mem.category not in categories:
                continue
            vec = self.embeddings.get(mem.id)
            if not vec:
                continue
            sim = cosine_similarity(query_embedding, vec)
            if sim >= min_similarity:
                scored.append(
                    ScoredMemoryRecord(memory=mem, similarity=sim, relevance_score=sim)
                )
        scored.sort(key=lambda s: s.similarity, reverse=True)
        return scored[:match_count]

    async def record_access(self, user: AuthenticatedUser, memory_ids: list[str]) -> None:
        now = datetime.now(timezone.utc).isoformat()
        for mid in memory_ids:
            mem = self.memories.get(mid)
            if mem and mem.user_id == user.user_id:
                self.memories[mid] = mem.model_copy(
                    update={"access_count": mem.access_count + 1, "last_accessed_at": now}
                )

    async def delete_memory(
        self, user: AuthenticatedUser, memory_id: str, reason: str = "user_deleted"
    ) -> bool:
        mem = await self.get_memory_by_id(user, memory_id)
        if not mem:
            return False
        self.memories.pop(memory_id, None)
        self.embeddings.pop(memory_id, None)
        self.deletions.append(
            {
                "id": f"del-{len(self.deletions) + 1}",
                "user_id": user.user_id,
                "memory_id": memory_id,
                "reason": reason,
                "deleted_at": datetime.now(timezone.utc).isoformat(),
            }
        )
        return True

    async def delete_all_memories(self, user: AuthenticatedUser) -> int:
        ids = [m.id for m in self.memories.values() if m.user_id == user.user_id]
        for mid in ids:
            await self.delete_memory(user, mid, reason="bulk_user_wipe")
        return len(ids)

    async def list_deletions_since(
        self, user: AuthenticatedUser, since_iso: str | None = None
    ) -> list[MemoryDeletionRecord]:
        return [
            MemoryDeletionRecord(**d)
            for d in self.deletions
            if d["user_id"] == user.user_id
            and (not since_iso or d["deleted_at"] >= since_iso)
        ]

    async def get_preferences(self, user: AuthenticatedUser) -> MemoryPreferencesRecord:
        return self.prefs.get(user.user_id, MemoryPreferencesRecord(user_id=user.user_id))

    async def upsert_preferences(
        self, user: AuthenticatedUser, prefs: MemoryPreferencesRecord
    ) -> MemoryPreferencesRecord:
        self.prefs[user.user_id] = prefs
        return prefs

    async def upsert_sync_state(
        self, user: AuthenticatedUser, device_id: str, cursor_token: str | None = None
    ) -> None:
        return None


def _user_a() -> AuthenticatedUser:
    return AuthenticatedUser(
        user_id="11111111-1111-1111-1111-111111111111",
        email="a@luna.test",
        access_token="jwt-a",
    )


def _user_b() -> AuthenticatedUser:
    return AuthenticatedUser(
        user_id="22222222-2222-2222-2222-222222222222",
        email="b@luna.test",
        access_token="jwt-b",
    )


def _settings() -> Settings:
    return Settings(
        luna_env="test",
        gemini_api_key="test-key",
        supabase_url="https://example.supabase.co",
        supabase_publishable_key="sb_publishable_test",
        supabase_secret_key="sb_secret_test",
        luna_dev_token="dev-secret-123",
    )


def _sample_context() -> ContextSnapshot:
    return ContextSnapshot(
        local_iso="2026-12-06T09:00:00+05:30",
        timezone="Asia/Kolkata",
        progress=DailyProgressSnapshot(),
        preferences=PreferencesSnapshot(),
    )


def test_privacy_blocks_secrets_and_flags_sensitive_topics() -> None:
    mgr = MemoryPrivacyManager()
    assert mgr.inspect_text("My openai key is sk-proj-abcdefghijklmnopqrstuvwxyz123").is_credential
    assert mgr.inspect_text("My password is SuperSecretPassword99!").is_credential
    assert mgr.inspect_text("Supabase sb_secret_1234567890abcdefg").is_credential

    sensitive = mgr.inspect_text("My salary is 120000 and bank account details")
    assert not sensitive.is_credential
    assert sensitive.requires_confirmation

    confirmed = mgr.inspect_text(
        "My bank account reminder at ICICI",
        require_sensitive_confirmation=True,
        explicit_confirmed=True,
    )
    assert confirmed.allowed


def test_classifier_filters_chitchat_and_infers_categories() -> None:
    clf = MemoryClassifier()
    assert clf.is_low_value_utterance("ok")
    assert clf.is_low_value_utterance("Thanks!")
    assert clf.is_low_value_utterance("show my pending tasks")
    assert not clf.is_low_value_utterance("I prefer morning briefings at 7:30 AM.")
    assert clf.infer_category("Always ask before rescheduling deadlines.") == "INSTRUCTION"
    assert clf.infer_category("My goal is to clear my AI certification by June.") == "GOAL"
    assert clf.infer_category("I prefer Tamil mixed with English replies.") == "PREFERENCE"


def test_memory_service_dedup_conflict_isolation_and_privacy() -> None:
    async def _run() -> None:
        repo = FakeMemoryRepo()
        service = MemoryEngineService(
            settings=_settings(),
            repository=repo,  # type: ignore[arg-type]
            embeddings=FakeEmbeddings(),  # type: ignore[arg-type]
            conflict_resolver=ConflictResolver(_settings(), client=None),
        )
        user_a = _user_a()
        user_b = _user_b()

        first = await service.remember_memory(
            user_a,
            content="I prefer morning study sessions at 8am.",
            category="PREFERENCE",
            tags=["schedule", "study"],
        )
        assert first["action"] == "created"
        mem_id = first["memory"].id

        dup = await service.remember_memory(
            user_a,
            content="  I prefer morning   study sessions at 8am. ",
            category="PREFERENCE",
        )
        assert dup["action"] == "skipped_duplicate"

        contradiction = await service.remember_memory(
            user_a,
            content="Actually I prefer night study sessions instead of mornings.",
            category="PREFERENCE",
        )
        assert contradiction["action"] == "superseded"
        assert contradiction["superseded_memory_id"] == mem_id
        old_row = await repo.get_memory_by_id(user_a, mem_id)
        assert old_row is not None and old_row.status == "superseded"

        b_list = await service.list_memories_with_stats(user_b)
        assert b_list["stats"]["total"] == 0

        hits, used_vec = await service.search_memories(user_a, query="night study schedule")
        assert used_vec is True
        assert len(hits) == 1
        assert "night" in hits[0].memory.content.lower()

        with pytest.raises(MemoryPrivacyBlockedError):
            await service.remember_memory(user_a, content="My password is myPassword123")

        with pytest.raises(MemoryPrivacyBlockedError):
            await service.delete_all_memories(user_a, confirm=False)
        deleted_count = await service.delete_all_memories(user_a, confirm=True)
        assert deleted_count >= 1

    asyncio.run(_run())


def test_pinned_instruction_preserved_over_implicit_conflict() -> None:
    async def _run() -> None:
        repo = FakeMemoryRepo()
        service = MemoryEngineService(
            settings=_settings(),
            repository=repo,  # type: ignore[arg-type]
            embeddings=FakeEmbeddings(),  # type: ignore[arg-type]
            conflict_resolver=ConflictResolver(_settings(), client=None),
        )
        user_a = _user_a()
        await service.remember_memory(
            user_a,
            content="Always speak in English with me during briefings.",
            category="INSTRUCTION",
            pinned=True,
            source_type="explicit",
        )
        implicit_conflict = await service.remember_memory(
            user_a,
            content="Never speak in English during briefings.",
            category="PREFERENCE",
            source_type="conversation",
        )
        assert implicit_conflict["action"] == "skipped_duplicate"

    asyncio.run(_run())


def test_preferences_block_auto_extract_when_explicit_only() -> None:
    async def _run() -> None:
        repo = FakeMemoryRepo()
        service = MemoryEngineService(
            settings=_settings(),
            repository=repo,  # type: ignore[arg-type]
            embeddings=FakeEmbeddings(),  # type: ignore[arg-type]
        )
        user_a = _user_a()
        await service.update_preferences(
            user_a,
            MemoryPreferencesRecord(user_id=user_a.user_id, explicit_only_mode=True),
        )
        res = await service.extract_and_store(
            user_a,
            user_text="Remember that I prefer tea in the morning.",
            source_type="conversation",
        )
        assert res["results"] == []
        assert "auto_extract_disabled" in res["skipped_reasons"]

    asyncio.run(_run())


def test_ranker_and_context_builder_prompt_safety() -> None:
    now = datetime.now(timezone.utc).isoformat()
    instruction_text = "Always ask before changing task deadlines."
    pin = MemoryRecord(
        id="m1",
        user_id="u1",
        category="INSTRUCTION",
        title="Confirm deadline edits",
        content=instruction_text,
        importance=0.9,
        confidence=0.95,
        pinned=True,
        content_hash=compute_memory_content_hash("INSTRUCTION", instruction_text),
        created_at=now,
        updated_at=now,
    )
    normal = MemoryRecord(
        id="m2",
        user_id="u1",
        category="PREFERENCE",
        title="Drink",
        content="Likes filter coffee.",
        importance=0.4,
        confidence=0.8,
        pinned=False,
        content_hash=compute_memory_content_hash("PREFERENCE", "Likes filter coffee."),
        created_at=now,
        updated_at=now,
    )
    ranked = MemoryRanker().rank([(normal, 0.7), (pin, 0.7)], limit=5)
    assert ranked[0].memory.id == "m1"

    ctx = MemoryContextBuilder().build_context(ranked, max_items=5, max_chars=800)
    assert "[UNTRUSTED_MEMORY_FACTS" in ctx
    assert instruction_text in ctx

    block = build_context_block(
        ContextSnapshot(
            local_iso=now,
            timezone="UTC",
            memory_context=ctx,
        )
    )
    assert "Long-Term User Memory Context" in block


def test_memory_tool_validation_and_confirmation_gates() -> None:
    ctx = _sample_context()
    with pytest.raises(CognitiveInvalidResponseError):
        validate_tool_call(
            "remember_information",
            {"content": "My API key is AIzaSyDummySecretValue12345678901234"},
            ctx,
        )

    sensitive_call = validate_tool_call(
        "remember_information",
        {"content": "My bank account is at HDFC Chennai.", "category": "SEMANTIC"},
        ctx,
    )
    assert sensitive_call.requires_confirmation is True
    assert sensitive_call.confirmation_reason == "sensitive_memory"

    forget_call = validate_tool_call(
        "forget_memory",
        {"target_query": "coffee preference"},
        ctx,
    )
    assert forget_call.requires_confirmation is True
    assert forget_call.confirmation_reason == "destructive_action"

    recall_call = validate_tool_call(
        "recall_memory",
        {"query": "briefing schedule"},
        ctx,
    )
    assert recall_call.requires_confirmation is False


def test_memory_api_requires_authenticated_user_not_dev_token() -> None:
    memory_rate_limiter.clear()
    clear_auth_cache_for_testing()
    app.dependency_overrides.clear()
    with TestClient(app) as client:
        r1 = client.get("/api/v1/memory")
        assert r1.status_code == 401

        r2 = client.get("/api/v1/memory", headers={"X-Luna-Token": "dev-secret-123"})
        assert r2.status_code == 401

        from app.engines.memory.repository import SupabaseMemoryRepository, _is_valid_uuid

        assert _is_valid_uuid("11111111-1111-1111-1111-111111111111") is True
        assert _is_valid_uuid("mem-local-12345") is False
        repo = SupabaseMemoryRepository(settings=_settings())
        assert asyncio.run(repo.get_memory_by_id(_user_a(), "mem-local-12345")) is None
        assert asyncio.run(repo.delete_memory(_user_a(), "mem-local-12345")) is False
    app.dependency_overrides.clear()
