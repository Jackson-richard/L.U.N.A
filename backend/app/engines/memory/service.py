"""High-level coordinator service for L.U.N.A. Phase 6 Memory Engine."""

from __future__ import annotations

from collections import Counter
from datetime import datetime, timezone
from typing import Any

from google import genai

from app.core.auth import AuthenticatedUser
from app.core.config import Settings
from app.core.errors import MemoryNotFoundError, MemoryPrivacyBlockedError
from app.engines.memory.classifier import MemoryClassifier
from app.engines.memory.conflict_resolver import ConflictResolver
from app.engines.memory.consolidator import MemoryConsolidator
from app.engines.memory.context_builder import MemoryContextBuilder
from app.engines.memory.embeddings import EmbeddingService
from app.engines.memory.extractor import MemoryExtractor
from app.engines.memory.models import (
    ALL_MEMORY_CATEGORIES,
    ExtractedMemoryCandidate,
    MemoryCategory,
    MemoryDeletionRecord,
    MemoryPreferencesRecord,
    MemoryRecord,
    MemorySourceType,
    MemoryStatus,
    ScoredMemoryRecord,
    compute_memory_content_hash,
)
from app.engines.memory.privacy import MemoryPrivacyManager
from app.engines.memory.repository import SupabaseMemoryRepository
from app.engines.memory.retriever import SemanticRetriever


class MemoryEngineService:
    """Orchestrates memory CRUD, extraction, search, conflict resolution, and sync."""

    def __init__(
        self,
        settings: Settings,
        *,
        repository: SupabaseMemoryRepository | None = None,
        embeddings: EmbeddingService | None = None,
        classifier: MemoryClassifier | None = None,
        privacy: MemoryPrivacyManager | None = None,
        extractor: MemoryExtractor | None = None,
        conflict_resolver: ConflictResolver | None = None,
        retriever: SemanticRetriever | None = None,
        context_builder: MemoryContextBuilder | None = None,
        genai_client: genai.Client | None = None,
    ) -> None:
        self.settings = settings
        self.classifier = classifier or MemoryClassifier()
        self.privacy = privacy or MemoryPrivacyManager()
        self.repository = repository or SupabaseMemoryRepository(settings=settings)
        self.embeddings = embeddings or EmbeddingService(settings=settings, client=genai_client)
        self.extractor = extractor or MemoryExtractor(
            settings=settings,
            client=genai_client,
            classifier=self.classifier,
            privacy_manager=self.privacy,
        )
        self.conflict_resolver = conflict_resolver or ConflictResolver(
            settings=settings, client=genai_client
        )
        self.retriever = retriever or SemanticRetriever(
            embeddings=self.embeddings, repository=self.repository
        )
        self.context_builder = context_builder or MemoryContextBuilder(privacy=self.privacy)
        self.consolidator = MemoryConsolidator()

    async def get_health_status(self) -> dict[str, Any]:
        schema_ready, schema_detail = await self.repository.probe_schema()
        return {
            "status": "ready"
            if (self.settings.is_supabase_configured and schema_ready)
            else "degraded",
            "supabase_configured": self.settings.is_supabase_configured,
            "schema_ready": schema_ready,
            "schema_detail": schema_detail,
            "embeddings_configured": self.embeddings.is_configured,
            "embedding_model": self.settings.gemini_embedding_model,
            "embedding_dimensions": self.settings.gemini_embedding_dimensions,
            "supported_categories": list(ALL_MEMORY_CATEGORIES),
        }

    async def remember_memory(
        self,
        user: AuthenticatedUser,
        *,
        content: str,
        category: MemoryCategory | None = None,
        title: str | None = None,
        summary: str | None = None,
        tags: list[str] | None = None,
        importance: float = 0.7,
        confidence: float = 0.9,
        pinned: bool = False,
        source_type: MemorySourceType = "explicit",
        source_conversation_id: str | None = None,
        explicit_confirmed: bool = False,
        metadata: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        """Store a memory after privacy checks, embedding generation, and conflict resolution."""
        prefs = await self.repository.get_preferences(user)
        resolved_category = (
            self.classifier.normalize_category(category)
            if category
            else self.classifier.infer_category(content)
        )
        cleaned_content = content.strip()
        resolved_title = self.classifier.build_title(cleaned_content, title)
        resolved_tags = self.classifier.sanitize_tags(tags)

        self.privacy.assert_storage_allowed(
            title=resolved_title,
            content=cleaned_content,
            category=resolved_category,
            source_type=source_type,
            prefs=prefs,
            explicit_confirmed=explicit_confirmed,
        )

        content_hash = compute_memory_content_hash(resolved_category, cleaned_content)

        # Fast path exact duplicate check
        exact = await self.repository.find_by_content_hash(user, content_hash)
        if exact is not None:
            return {
                "action": "skipped_duplicate",
                "reason": "An identical active memory already exists.",
                "memory": exact,
                "superseded_memory_id": None,
            }

        # Embed candidate (if Gemini configured; graceful degrade if offline/quota hit)
        embedding: list[float] | None = None
        if self.embeddings.is_configured:
            try:
                embedding = await self.embeddings.embed_text(
                    f"{resolved_category}: {resolved_title}. {cleaned_content}"
                )
            except Exception:
                embedding = None

        similar: list[ScoredMemoryRecord] = []
        if embedding is not None:
            try:
                similar = await self.repository.match_memories(
                    user,
                    query_embedding=embedding,
                    match_count=6,
                    min_similarity=0.65,
                )
            except Exception:
                similar = []

        candidate = ExtractedMemoryCandidate(
            category=resolved_category,
            title=resolved_title,
            content=cleaned_content,
            summary=summary,
            tags=resolved_tags,
            importance=importance,
            confidence=confidence,
            pinned=pinned or resolved_category == "INSTRUCTION",
            source_type=source_type,
            source_conversation_id=source_conversation_id,
            source_excerpt=self.privacy.sanitize_excerpt(cleaned_content),
        )
        outcome = await self.conflict_resolver.resolve(candidate, similar)

        if outcome.decision == "skip_duplicate" and outcome.target_memory_id:
            target = await self.repository.get_memory_by_id(user, outcome.target_memory_id)
            if target is not None:
                return {
                    "action": "skipped_duplicate",
                    "reason": outcome.reason,
                    "memory": target,
                    "superseded_memory_id": None,
                }

        if outcome.decision == "merge_existing" and outcome.target_memory_id:
            new_text = outcome.merged_content or cleaned_content
            new_hash = compute_memory_content_hash(resolved_category, new_text)
            updated = await self.repository.update_memory(
                user,
                outcome.target_memory_id,
                {
                    "content": new_text,
                    "tags": outcome.merged_tags or resolved_tags,
                    "importance": outcome.merged_importance or importance,
                    "confidence": outcome.merged_confidence or confidence,
                    "content_hash": new_hash,
                },
            )
            if embedding is not None:
                await self.repository.upsert_embedding(
                    user,
                    memory_id=updated.id,
                    model_name=self.settings.gemini_embedding_model,
                    dimensions=self.settings.gemini_embedding_dimensions,
                    content_hash=new_hash,
                    embedding=embedding,
                )
            return {
                "action": "merged",
                "reason": outcome.reason,
                "memory": updated,
                "superseded_memory_id": None,
            }

        expires_at = self.privacy.compute_expiry_iso(
            prefs, pinned=candidate.pinned, category=resolved_category
        )
        created = await self.repository.create_memory(
            user,
            category=resolved_category,
            title=resolved_title,
            content=cleaned_content,
            summary=summary,
            tags=resolved_tags,
            importance=importance,
            confidence=confidence,
            source_type=source_type,
            source_conversation_id=source_conversation_id,
            pinned=candidate.pinned,
            expires_at=expires_at,
            content_hash=content_hash,
            metadata=metadata,
        )

        if embedding is not None:
            await self.repository.upsert_embedding(
                user,
                memory_id=created.id,
                model_name=self.settings.gemini_embedding_model,
                dimensions=self.settings.gemini_embedding_dimensions,
                content_hash=content_hash,
                embedding=embedding,
            )

        await self.repository.add_source(
            user,
            memory_id=created.id,
            source_kind="voice_turn"
            if source_type == "voice"
            else ("conversation_turn" if source_type == "conversation" else "manual_entry"),
            source_ref=source_conversation_id,
            excerpt=candidate.source_excerpt,
        )

        superseded_id: str | None = None
        if outcome.decision == "supersede_existing" and outcome.target_memory_id:
            superseded_id = outcome.target_memory_id
            await self.repository.update_memory(
                user,
                superseded_id,
                {"status": "superseded", "superseded_by": created.id},
            )

        return {
            "action": "superseded" if superseded_id else "created",
            "reason": outcome.reason,
            "memory": created,
            "superseded_memory_id": superseded_id,
        }

    async def extract_and_store(
        self,
        user: AuthenticatedUser,
        *,
        user_text: str,
        assistant_text: str | None = None,
        conversation_id: str | None = None,
        source_type: MemorySourceType = "conversation",
    ) -> dict[str, Any]:
        """Extract durable memories from a conversation turn and persist approved candidates."""
        prefs = await self.repository.get_preferences(user)
        candidates, skipped = await self.extractor.extract_from_interaction(
            user_text=user_text,
            assistant_text=assistant_text,
            conversation_id=conversation_id,
            source_type=source_type,
            prefs=prefs,
        )
        stored: list[dict[str, Any]] = []
        for cand in candidates:
            try:
                res = await self.remember_memory(
                    user,
                    content=cand.content,
                    category=cand.category,
                    title=cand.title,
                    tags=cand.tags,
                    importance=cand.importance,
                    confidence=cand.confidence,
                    pinned=cand.pinned,
                    source_type=cand.source_type,
                    source_conversation_id=cand.source_conversation_id,
                    explicit_confirmed=False,
                )
                stored.append(res)
            except MemoryPrivacyBlockedError as exc:
                skipped.append(exc.details.get("reason") if exc.details else "privacy_blocked")

        return {"results": stored, "skipped_reasons": skipped}

    async def search_memories(
        self,
        user: AuthenticatedUser,
        *,
        query: str,
        categories: list[MemoryCategory] | None = None,
        limit: int = 8,
        min_similarity: float = 0.25,
        include_archived: bool = False,
        record_usage: bool = True,
    ) -> tuple[list[ScoredMemoryRecord], bool]:
        return await self.retriever.search(
            user,
            query=query,
            categories=categories,
            limit=limit,
            min_similarity=min_similarity,
            include_archived=include_archived,
            record_usage=record_usage,
        )

    async def build_prompt_context(
        self,
        user: AuthenticatedUser | None,
        *,
        query: str,
        max_items: int = 7,
    ) -> str:
        """Retrieve relevant user memories formatted safely for Cognitive/Proactive prompts."""
        if user is None or not self.settings.is_supabase_configured:
            return ""
        try:
            prefs = await self.repository.get_preferences(user)
            if not prefs.memory_enabled:
                return ""
            scored, _ = await self.search_memories(
                user,
                query=query,
                limit=max_items,
                min_similarity=0.22,
                record_usage=True,
            )
            return self.context_builder.build_context(scored, max_items=max_items)
        except Exception:
            return ""

    async def list_memories_with_stats(
        self,
        user: AuthenticatedUser,
        *,
        category: MemoryCategory | None = None,
        status_filter: MemoryStatus | None = "active",
        pinned_only: bool = False,
        search_query: str | None = None,
        limit: int = 100,
    ) -> dict[str, Any]:
        memories = await self.repository.list_memories(
            user,
            category=category,
            status_filter=status_filter,
            pinned_only=pinned_only,
            search_query=search_query,
            limit=limit,
        )
        # Auto-archive expired unpinned memories best-effort
        expired_ids = self.consolidator.find_expired_memory_ids(memories)
        if expired_ids:
            for exp_id in expired_ids[:10]:
                try:
                    await self.repository.update_memory(user, exp_id, {"status": "archived"})
                except Exception:
                    pass
            expired_set = set(expired_ids)
            memories = [m for m in memories if m.id not in expired_set]

        counts = Counter(m.category for m in memories if m.status == "active")
        return {
            "memories": memories,
            "stats": {
                "total": len(memories),
                "active": sum(1 for m in memories if m.status == "active"),
                "pinned": sum(1 for m in memories if m.pinned),
                "by_category": {cat: counts.get(cat, 0) for cat in ALL_MEMORY_CATEGORIES},
            },
        }

    async def update_memory(
        self,
        user: AuthenticatedUser,
        memory_id: str,
        *,
        title: str | None = None,
        content: str | None = None,
        category: MemoryCategory | None = None,
        tags: list[str] | None = None,
        importance: float | None = None,
        pinned: bool | None = None,
        status: MemoryStatus | None = None,
        explicit_confirmed: bool = False,
    ) -> MemoryRecord:
        existing = await self.repository.get_memory_by_id(user, memory_id)
        if not existing:
            raise MemoryNotFoundError(memory_id)

        prefs = await self.repository.get_preferences(user)
        next_content = content.strip() if content is not None else existing.content
        next_title = (
            self.classifier.build_title(next_content, title)
            if title is not None
            else existing.title
        )
        next_category = (
            self.classifier.normalize_category(category)
            if category is not None
            else existing.category
        )
        self.privacy.assert_storage_allowed(
            title=next_title,
            content=next_content,
            category=next_category,
            source_type="explicit",
            prefs=prefs,
            explicit_confirmed=explicit_confirmed,
        )

        patch: dict[str, Any] = {}
        if title is not None:
            patch["title"] = next_title
        if content is not None:
            patch["content"] = next_content
        if category is not None:
            patch["category"] = next_category
        if tags is not None:
            patch["tags"] = self.classifier.sanitize_tags(tags)
        if importance is not None:
            patch["importance"] = importance
        if pinned is not None:
            patch["pinned"] = pinned
        if status is not None:
            patch["status"] = status

        if content is not None or category is not None:
            patch["content_hash"] = compute_memory_content_hash(next_category, next_content)

        updated = await self.repository.update_memory(user, memory_id, patch)
        if (
            content is not None or title is not None or category is not None
        ) and self.embeddings.is_configured:
            try:
                vec = await self.embeddings.embed_text(
                    f"{updated.category}: {updated.title}. {updated.content}"
                )
                await self.repository.upsert_embedding(
                    user,
                    memory_id=updated.id,
                    model_name=self.settings.gemini_embedding_model,
                    dimensions=self.settings.gemini_embedding_dimensions,
                    content_hash=updated.content_hash,
                    embedding=vec,
                )
            except Exception:
                pass
        return updated

    async def delete_memory(self, user: AuthenticatedUser, memory_id: str) -> bool:
        deleted = await self.repository.delete_memory(user, memory_id)
        if not deleted:
            raise MemoryNotFoundError(memory_id)
        return True

    async def delete_all_memories(self, user: AuthenticatedUser, *, confirm: bool) -> int:
        if not confirm:
            raise MemoryPrivacyBlockedError(
                "Deleting all stored memories requires explicit confirmation (confirm=true).",
                reason="bulk_delete_confirmation_required",
            )
        return await self.repository.delete_all_memories(user)

    async def get_preferences(self, user: AuthenticatedUser) -> MemoryPreferencesRecord:
        return await self.repository.get_preferences(user)

    async def update_preferences(
        self, user: AuthenticatedUser, prefs: MemoryPreferencesRecord
    ) -> MemoryPreferencesRecord:
        normalized = prefs.model_copy(update={"user_id": user.user_id})
        return await self.repository.upsert_preferences(user, normalized)

    async def sync_batch(
        self,
        user: AuthenticatedUser,
        *,
        device_id: str,
        last_synced_at: str | None = None,
        upserts: list[dict[str, Any]] | None = None,
        deletions: list[str] | None = None,
    ) -> dict[str, Any]:
        """Reconcile offline mobile mutations and return latest server state & tombstones."""
        prefs = await self.repository.get_preferences(user)
        if not prefs.cloud_sync_enabled:
            raise MemoryPrivacyBlockedError(
                "Cloud sync is disabled in your Privacy Settings.",
                reason="cloud_sync_disabled",
            )

        deleted_ids: list[str] = []
        for mem_id in deletions or []:
            try:
                if await self.repository.delete_memory(user, mem_id, reason="mobile_sync_delete"):
                    deleted_ids.append(mem_id)
            except Exception:
                pass

        applied_upserts: list[MemoryRecord] = []
        for item in upserts or []:
            mem_id = str(item.get("id") or "").strip()
            existing = await self.repository.get_memory_by_id(user, mem_id) if mem_id else None
            if existing is not None:
                client_updated = str(item.get("updated_at") or "")
                if client_updated and client_updated < existing.updated_at:
                    # Server record is newer -> keep server version
                    continue
                updated = await self.update_memory(
                    user,
                    existing.id,
                    title=item.get("title"),
                    content=item.get("content"),
                    category=item.get("category"),
                    tags=item.get("tags"),
                    importance=item.get("importance"),
                    pinned=item.get("pinned"),
                    status=item.get("status"),
                    explicit_confirmed=True,
                )
                applied_upserts.append(updated)
            else:
                res = await self.remember_memory(
                    user,
                    content=str(item.get("content") or ""),
                    category=item.get("category"),
                    title=item.get("title"),
                    tags=item.get("tags"),
                    importance=float(item.get("importance", 0.7)),
                    confidence=float(item.get("confidence", 0.9)),
                    pinned=bool(item.get("pinned", False)),
                    source_type=item.get("source_type") or "explicit",
                    explicit_confirmed=True,
                    metadata={"client_local_id": mem_id} if mem_id else None,
                )
                applied_upserts.append(res["memory"])

        server_memories = await self.repository.list_memories(
            user, status_filter=None, limit=200
        )
        tombstones: list[MemoryDeletionRecord] = await self.repository.list_deletions_since(
            user, since_iso=last_synced_at
        )
        now_iso = datetime.now(timezone.utc).isoformat()
        await self.repository.upsert_sync_state(user, device_id=device_id)

        return {
            "synced_at": now_iso,
            "applied_upserts": len(applied_upserts),
            "applied_deletions": len(deleted_ids),
            "memories": server_memories,
            "tombstones": tombstones,
            "preferences": prefs,
        }

    async def export_user_data(self, user: AuthenticatedUser) -> dict[str, Any]:
        memories = await self.repository.list_memories(user, status_filter=None, limit=200)
        prefs = await self.repository.get_preferences(user)
        return {
            "exported_at": datetime.now(timezone.utc).isoformat(),
            "user_id": user.user_id,
            "email": user.email,
            "preferences": prefs.model_dump(),
            "memories": [m.model_dump() for m in memories],
            "total_memories": len(memories),
        }
