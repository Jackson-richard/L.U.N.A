"""Supabase PostgREST & pgvector RPC repository strictly scoped by user JWT & RLS."""

from __future__ import annotations

import uuid
from datetime import datetime, timezone
from typing import Any

import httpx

from app.core.auth import AuthenticatedUser
from app.core.config import Settings
from app.core.errors import (
    MemoryNotFoundError,
    MemorySchemaNotReadyError,
    MemoryServiceNotConfiguredError,
    MemoryUpstreamError,
    UnauthorizedError,
)
from app.engines.memory.embeddings import format_pgvector_literal
from app.engines.memory.models import (
    MemoryCategory,
    MemoryDeletionRecord,
    MemoryPreferencesRecord,
    MemoryRecord,
    MemorySourceType,
    MemoryStatus,
    ScoredMemoryRecord,
)


def _is_valid_uuid(value: str) -> bool:
    try:
        uuid.UUID(value.strip())
        return True
    except (ValueError, AttributeError):
        return False


def _is_schema_missing_response(status_code: int, body_text: str) -> bool:
    if status_code not in {400, 404}:
        return False
    lowered = body_text.lower()
    return any(
        marker in lowered
        for marker in (
            "pgrst205",
            "pgrst202",
            "42p01",
            "42883",
            "could not find the table",
            "schema cache",
        )
    )


class SupabaseMemoryRepository:
    """HTTP PostgREST/RPC repository passing the verified user JWT to preserve RLS."""

    def __init__(self, settings: Settings, http_client: httpx.AsyncClient | None = None) -> None:
        self.settings = settings
        self._http_client = http_client
        self._pooled_client: httpx.AsyncClient | None = None

    def _base_url(self) -> str:
        if not self.settings.is_supabase_configured or not self.settings.supabase_url:
            raise MemoryServiceNotConfiguredError("SUPABASE_URL or API key is not configured.")
        return self.settings.supabase_url.rstrip("/")

    def _headers(self, user: AuthenticatedUser, *, prefer: str | None = None) -> dict[str, str]:
        api_key = self.settings.effective_supabase_api_key or ""
        token = user.access_token or ""
        if not token:
            raise UnauthorizedError("User JWT is required for Supabase RLS queries.")
        headers = {
            "apikey": api_key,
            "Authorization": f"Bearer {token}",
            "Content-Type": "application/json",
        }
        if prefer:
            headers["Prefer"] = prefer
        return headers

    async def _request(
        self,
        method: str,
        path: str,
        user: AuthenticatedUser | None,
        *,
        params: dict[str, Any] | None = None,
        json_body: Any = None,
        prefer: str | None = None,
    ) -> Any:
        base = self._base_url()
        url = f"{base}{path}"
        if user is not None:
            headers = self._headers(user, prefer=prefer)
        else:
            api_key = (
                self.settings.effective_supabase_secret_key
                or self.settings.effective_supabase_api_key
                or ""
            )
            headers = {
                "apikey": api_key,
                "Authorization": f"Bearer {api_key}",
                "Content-Type": "application/json",
            }

        client = self._http_client
        if client is None:
            if self._pooled_client is None or self._pooled_client.is_closed:
                self._pooled_client = httpx.AsyncClient(
                    timeout=self.settings.supabase_timeout_seconds,
                    limits=httpx.Limits(max_connections=25, max_keepalive_connections=12),
                )
            client = self._pooled_client

        try:
            response = await client.request(
                method,
                url,
                headers=headers,
                params=params,
                json=json_body,
            )
        except httpx.HTTPError as exc:
            raise MemoryUpstreamError(f"Supabase connection error: {type(exc).__name__}") from exc

        if response.status_code in {401, 403}:
            raise UnauthorizedError("Supabase rejected credentials or RLS authorization.")

        if _is_schema_missing_response(response.status_code, response.text):
            raise MemorySchemaNotReadyError(response.text[:300])

        if response.status_code >= 400:
            raise MemoryUpstreamError(
                f"Supabase error ({response.status_code}): {response.text[:240]}",
                status_code=502,
            )

        if not response.text.strip():
            return None
        try:
            return response.json()
        except ValueError:
            return None

    async def probe_schema(self) -> tuple[bool, str | None]:
        """Check without auth if public.memories is visible in Supabase PostgREST schema."""
        if not self.settings.is_supabase_configured:
            return False, "Supabase credentials not configured."
        try:
            await self._request(
                "GET", "/rest/v1/memories", None, params={"select": "id", "limit": "1"}
            )
            return True, None
        except MemorySchemaNotReadyError as exc:
            return False, exc.message
        except Exception as exc:
            return False, str(exc)

    async def list_memories(
        self,
        user: AuthenticatedUser,
        *,
        category: MemoryCategory | None = None,
        status_filter: MemoryStatus | None = "active",
        pinned_only: bool = False,
        search_query: str | None = None,
        limit: int = 50,
        offset: int = 0,
    ) -> list[MemoryRecord]:
        params: dict[str, Any] = {
            "select": "*",
            "user_id": f"eq.{user.user_id}",
            "order": "pinned.desc,updated_at.desc",
            "limit": str(max(1, min(limit, 200))),
            "offset": str(max(0, offset)),
        }
        if category:
            params["category"] = f"eq.{category}"
        if status_filter:
            params["status"] = f"eq.{status_filter}"
        else:
            params["status"] = "neq.deleted"
        if pinned_only:
            params["pinned"] = "eq.true"
        if search_query and search_query.strip():
            needle = search_query.strip().replace("*", "")
            params["or"] = f"(title.ilike.*{needle}*,content.ilike.*{needle}*)"

        rows = await self._request("GET", "/rest/v1/memories", user, params=params)
        return [MemoryRecord(**row) for row in (rows or [])]

    async def get_memory_by_id(
        self, user: AuthenticatedUser, memory_id: str
    ) -> MemoryRecord | None:
        if not _is_valid_uuid(memory_id):
            return None
        rows = await self._request(
            "GET",
            "/rest/v1/memories",
            user,
            params={
                "select": "*",
                "id": f"eq.{memory_id}",
                "user_id": f"eq.{user.user_id}",
                "limit": "1",
            },
        )
        if not rows:
            return None
        return MemoryRecord(**rows[0])

    async def find_by_content_hash(
        self, user: AuthenticatedUser, content_hash: str
    ) -> MemoryRecord | None:
        rows = await self._request(
            "GET",
            "/rest/v1/memories",
            user,
            params={
                "select": "*",
                "user_id": f"eq.{user.user_id}",
                "content_hash": f"eq.{content_hash}",
                "status": "eq.active",
                "limit": "1",
            },
        )
        if not rows:
            return None
        return MemoryRecord(**rows[0])

    async def create_memory(
        self,
        user: AuthenticatedUser,
        *,
        category: MemoryCategory,
        title: str,
        content: str,
        summary: str | None,
        tags: list[str],
        importance: float,
        confidence: float,
        source_type: MemorySourceType,
        source_conversation_id: str | None,
        pinned: bool,
        expires_at: str | None,
        content_hash: str,
        metadata: dict[str, Any] | None = None,
    ) -> MemoryRecord:
        payload = {
            "user_id": user.user_id,
            "category": category,
            "title": title,
            "content": content,
            "summary": summary,
            "tags": tags,
            "importance": importance,
            "confidence": confidence,
            "source_type": source_type,
            "source_conversation_id": source_conversation_id,
            "pinned": pinned,
            "status": "active",
            "expires_at": expires_at,
            "content_hash": content_hash,
            "metadata": metadata or {},
        }
        rows = await self._request(
            "POST",
            "/rest/v1/memories",
            user,
            json_body=payload,
            prefer="return=representation",
        )
        if not rows:
            raise MemoryUpstreamError("Supabase did not return created memory row.")
        return MemoryRecord(**rows[0])

    async def update_memory(
        self,
        user: AuthenticatedUser,
        memory_id: str,
        patch: dict[str, Any],
    ) -> MemoryRecord:
        if not _is_valid_uuid(memory_id):
            raise MemoryNotFoundError(memory_id)
        safe_patch = {k: v for k, v in patch.items() if k != "user_id"}
        rows = await self._request(
            "PATCH",
            "/rest/v1/memories",
            user,
            params={"id": f"eq.{memory_id}", "user_id": f"eq.{user.user_id}"},
            json_body=safe_patch,
            prefer="return=representation",
        )
        if not rows:
            raise MemoryNotFoundError(memory_id)
        return MemoryRecord(**rows[0])

    async def upsert_embedding(
        self,
        user: AuthenticatedUser,
        *,
        memory_id: str,
        model_name: str,
        dimensions: int,
        content_hash: str,
        embedding: list[float],
    ) -> None:
        payload = {
            "memory_id": memory_id,
            "user_id": user.user_id,
            "model_name": model_name,
            "dimensions": dimensions,
            "content_hash": content_hash,
            "embedding": format_pgvector_literal(embedding),
        }
        await self._request(
            "POST",
            "/rest/v1/memory_embeddings",
            user,
            params={"on_conflict": "memory_id"},
            json_body=payload,
            prefer="resolution=merge-duplicates,return=minimal",
        )

    async def add_source(
        self,
        user: AuthenticatedUser,
        *,
        memory_id: str,
        source_kind: str,
        source_ref: str | None,
        excerpt: str | None,
    ) -> None:
        await self._request(
            "POST",
            "/rest/v1/memory_sources",
            user,
            json_body={
                "memory_id": memory_id,
                "user_id": user.user_id,
                "source_kind": source_kind,
                "source_ref": source_ref,
                "excerpt": excerpt,
            },
            prefer="return=minimal",
        )

    async def match_memories(
        self,
        user: AuthenticatedUser,
        *,
        query_embedding: list[float],
        match_count: int = 15,
        categories: list[MemoryCategory] | None = None,
        min_similarity: float = 0.25,
        include_archived: bool = False,
    ) -> list[ScoredMemoryRecord]:
        rows = await self._request(
            "POST",
            "/rest/v1/rpc/match_memories",
            user,
            json_body={
                "p_user_id": user.user_id,
                "p_query_embedding": format_pgvector_literal(query_embedding),
                "p_match_count": match_count,
                "p_categories": categories,
                "p_min_similarity": min_similarity,
                "p_include_archived": include_archived,
            },
        )
        results: list[ScoredMemoryRecord] = []
        for row in rows or []:
            sim = float(row.pop("similarity", 0.0))
            mem = MemoryRecord(**row)
            results.append(ScoredMemoryRecord(memory=mem, similarity=sim, relevance_score=sim))
        return results

    async def record_access(self, user: AuthenticatedUser, memory_ids: list[str]) -> None:
        if not memory_ids:
            return
        await self._request(
            "POST",
            "/rest/v1/rpc/record_memory_access",
            user,
            json_body={"p_user_id": user.user_id, "p_memory_ids": memory_ids},
        )

    async def delete_memory(
        self, user: AuthenticatedUser, memory_id: str, reason: str = "user_deleted"
    ) -> bool:
        if not _is_valid_uuid(memory_id):
            return False
        existing = await self.get_memory_by_id(user, memory_id)
        if not existing:
            return False

        await self._request(
            "DELETE",
            "/rest/v1/memories",
            user,
            params={"id": f"eq.{memory_id}", "user_id": f"eq.{user.user_id}"},
            prefer="return=minimal",
        )
        await self._request(
            "POST",
            "/rest/v1/memory_deletion_records",
            user,
            json_body={
                "user_id": user.user_id,
                "memory_id": memory_id,
                "reason": reason,
            },
            prefer="return=minimal",
        )
        return True

    async def delete_all_memories(self, user: AuthenticatedUser) -> int:
        existing = await self.list_memories(user, status_filter=None, limit=200)
        count = len(existing)
        if count > 0:
            await self._request(
                "DELETE",
                "/rest/v1/memories",
                user,
                params={"user_id": f"eq.{user.user_id}"},
                prefer="return=minimal",
            )
            tombstones = [
                {
                    "user_id": user.user_id,
                    "memory_id": item.id,
                    "reason": "bulk_user_wipe",
                }
                for item in existing
            ]
            await self._request(
                "POST",
                "/rest/v1/memory_deletion_records",
                user,
                json_body=tombstones,
                prefer="return=minimal",
            )
        return count

    async def list_deletions_since(
        self, user: AuthenticatedUser, since_iso: str | None = None
    ) -> list[MemoryDeletionRecord]:
        params: dict[str, Any] = {
            "select": "*",
            "user_id": f"eq.{user.user_id}",
            "order": "deleted_at.desc",
            "limit": "200",
        }
        if since_iso:
            params["deleted_at"] = f"gte.{since_iso}"
        rows = await self._request(
            "GET", "/rest/v1/memory_deletion_records", user, params=params
        )
        return [MemoryDeletionRecord(**row) for row in (rows or [])]

    async def get_preferences(self, user: AuthenticatedUser) -> MemoryPreferencesRecord:
        rows = await self._request(
            "GET",
            "/rest/v1/memory_preferences",
            user,
            params={"select": "*", "user_id": f"eq.{user.user_id}", "limit": "1"},
        )
        if not rows:
            return MemoryPreferencesRecord(user_id=user.user_id)
        return MemoryPreferencesRecord(**rows[0])

    async def upsert_preferences(
        self, user: AuthenticatedUser, prefs: MemoryPreferencesRecord
    ) -> MemoryPreferencesRecord:
        payload = {
            "user_id": user.user_id,
            "memory_enabled": prefs.memory_enabled,
            "auto_extract_enabled": prefs.auto_extract_enabled,
            "explicit_only_mode": prefs.explicit_only_mode,
            "require_sensitive_confirmation": prefs.require_sensitive_confirmation,
            "cloud_sync_enabled": prefs.cloud_sync_enabled,
            "retention_days": prefs.retention_days,
            "excluded_categories": prefs.excluded_categories,
        }
        rows = await self._request(
            "POST",
            "/rest/v1/memory_preferences",
            user,
            params={"on_conflict": "user_id"},
            json_body=payload,
            prefer="resolution=merge-duplicates,return=representation",
        )
        if not rows:
            return prefs
        return MemoryPreferencesRecord(**rows[0])

    async def upsert_sync_state(
        self,
        user: AuthenticatedUser,
        device_id: str,
        cursor_token: str | None = None,
    ) -> None:
        await self._request(
            "POST",
            "/rest/v1/memory_sync_state",
            user,
            params={"on_conflict": "user_id,device_id"},
            json_body={
                "user_id": user.user_id,
                "device_id": device_id,
                "last_synced_at": datetime.now(timezone.utc).isoformat(),
                "cursor_token": cursor_token,
            },
            prefer="resolution=merge-duplicates,return=minimal",
        )
