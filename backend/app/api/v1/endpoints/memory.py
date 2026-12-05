"""Versioned Memory Engine API endpoints strictly isolated per Supabase user."""

from __future__ import annotations

from typing import Annotated, Any

from fastapi import APIRouter, Depends, Query

from app.api.schemas.memory import (
    CreateMemoryRequest,
    DeleteMemoryResponse,
    ExtractMemoriesRequest,
    ExtractMemoriesResponse,
    ListMemoriesResponse,
    MemoryMutationResponse,
    MemoryPreferencesResponse,
    MemoryStatusResponse,
    MemorySyncRequest,
    MemorySyncResponse,
    SearchMemoriesRequest,
    SearchMemoriesResponse,
    UpdateMemoryPreferencesRequest,
    UpdateMemoryRequest,
)
from app.core.auth import AuthenticatedUser, require_authenticated_user
from app.core.config import Settings, get_settings
from app.core.security import enforce_memory_rate_limit
from app.engines.memory.models import (
    MemoryCategory,
    MemoryPreferencesRecord,
    MemoryRecord,
    MemoryStatus,
)
from app.engines.memory.service import MemoryEngineService

router = APIRouter(prefix="/memory", tags=["memory"])


def get_memory_service(
    settings: Annotated[Settings, Depends(get_settings)],
) -> MemoryEngineService:
    """Dependency returning a configured MemoryEngineService."""
    return MemoryEngineService(settings=settings)


@router.get(
    "/status",
    response_model=MemoryStatusResponse,
    summary="Memory Engine readiness, embedding model, and Supabase schema status",
)
async def get_memory_status(
    service: Annotated[MemoryEngineService, Depends(get_memory_service)],
) -> MemoryStatusResponse:
    """Report non-sensitive Memory Engine readiness and schema migration state."""
    return MemoryStatusResponse(**(await service.get_health_status()))


@router.get(
    "",
    response_model=ListMemoriesResponse,
    dependencies=[Depends(enforce_memory_rate_limit)],
    summary="List authenticated user memories and category statistics",
)
async def list_memories(
    user: Annotated[AuthenticatedUser, Depends(require_authenticated_user)],
    service: Annotated[MemoryEngineService, Depends(get_memory_service)],
    category: Annotated[MemoryCategory | None, Query()] = None,
    status: Annotated[MemoryStatus | None, Query()] = "active",
    pinned_only: Annotated[bool, Query()] = False,
    search: Annotated[str | None, Query(max_length=200)] = None,
    limit: Annotated[int, Query(ge=1, le=200)] = 100,
) -> ListMemoriesResponse:
    result = await service.list_memories_with_stats(
        user,
        category=category,
        status_filter=status,
        pinned_only=pinned_only,
        search_query=search,
        limit=limit,
    )
    return ListMemoriesResponse(**result)


@router.post(
    "",
    response_model=MemoryMutationResponse,
    dependencies=[Depends(enforce_memory_rate_limit)],
    summary="Store or intelligently merge a long-term user memory",
)
async def create_memory(
    body: CreateMemoryRequest,
    user: Annotated[AuthenticatedUser, Depends(require_authenticated_user)],
    service: Annotated[MemoryEngineService, Depends(get_memory_service)],
) -> MemoryMutationResponse:
    result = await service.remember_memory(
        user,
        content=body.content,
        category=body.category,
        title=body.title,
        summary=body.summary,
        tags=body.tags,
        importance=body.importance,
        confidence=body.confidence,
        pinned=body.pinned,
        source_type=body.source_type,
        source_conversation_id=body.source_conversation_id,
        explicit_confirmed=body.explicit_confirmed,
        metadata=body.metadata,
    )
    return MemoryMutationResponse(**result)


@router.post(
    "/extract",
    response_model=ExtractMemoriesResponse,
    dependencies=[Depends(enforce_memory_rate_limit)],
    summary="Extract durable memories from a conversation turn using Gemini",
)
async def extract_memories(
    body: ExtractMemoriesRequest,
    user: Annotated[AuthenticatedUser, Depends(require_authenticated_user)],
    service: Annotated[MemoryEngineService, Depends(get_memory_service)],
) -> ExtractMemoriesResponse:
    result = await service.extract_and_store(
        user,
        user_text=body.user_text,
        assistant_text=body.assistant_text,
        conversation_id=body.conversation_id,
        source_type=body.source_type,
    )
    return ExtractMemoriesResponse(
        results=[MemoryMutationResponse(**item) for item in result["results"]],
        skipped_reasons=result["skipped_reasons"],
    )


@router.post(
    "/search",
    response_model=SearchMemoriesResponse,
    dependencies=[Depends(enforce_memory_rate_limit)],
    summary="Run semantic pgvector search across user memories",
)
async def search_memories(
    body: SearchMemoriesRequest,
    user: Annotated[AuthenticatedUser, Depends(require_authenticated_user)],
    service: Annotated[MemoryEngineService, Depends(get_memory_service)],
) -> SearchMemoriesResponse:
    scored, used_vector = await service.search_memories(
        user,
        query=body.query,
        categories=body.categories,
        limit=body.limit,
        min_similarity=body.min_similarity,
        include_archived=body.include_archived,
        record_usage=body.record_usage,
    )
    formatted = service.context_builder.build_context(scored, max_items=body.limit)
    return SearchMemoriesResponse(
        results=scored,
        used_vector_search=used_vector,
        formatted_context=formatted,
    )


@router.get(
    "/preferences",
    response_model=MemoryPreferencesResponse,
    dependencies=[Depends(enforce_memory_rate_limit)],
    summary="Fetch per-user memory privacy and retention preferences",
)
async def get_memory_preferences(
    user: Annotated[AuthenticatedUser, Depends(require_authenticated_user)],
    service: Annotated[MemoryEngineService, Depends(get_memory_service)],
) -> MemoryPreferencesResponse:
    prefs = await service.get_preferences(user)
    return MemoryPreferencesResponse(preferences=prefs)


@router.put(
    "/preferences",
    response_model=MemoryPreferencesResponse,
    dependencies=[Depends(enforce_memory_rate_limit)],
    summary="Update per-user memory privacy and retention preferences",
)
async def update_memory_preferences(
    body: UpdateMemoryPreferencesRequest,
    user: Annotated[AuthenticatedUser, Depends(require_authenticated_user)],
    service: Annotated[MemoryEngineService, Depends(get_memory_service)],
) -> MemoryPreferencesResponse:
    updated = await service.update_preferences(
        user,
        MemoryPreferencesRecord(
            user_id=user.user_id,
            memory_enabled=body.memory_enabled,
            auto_extract_enabled=body.auto_extract_enabled,
            explicit_only_mode=body.explicit_only_mode,
            require_sensitive_confirmation=body.require_sensitive_confirmation,
            cloud_sync_enabled=body.cloud_sync_enabled,
            retention_days=body.retention_days,
            excluded_categories=body.excluded_categories,
        ),
    )
    return MemoryPreferencesResponse(preferences=updated)


@router.post(
    "/sync",
    response_model=MemorySyncResponse,
    dependencies=[Depends(enforce_memory_rate_limit)],
    summary="Bidirectional incremental sync with mobile SQLite offline cache",
)
async def sync_memories(
    body: MemorySyncRequest,
    user: Annotated[AuthenticatedUser, Depends(require_authenticated_user)],
    service: Annotated[MemoryEngineService, Depends(get_memory_service)],
) -> MemorySyncResponse:
    result = await service.sync_batch(
        user,
        device_id=body.device_id,
        last_synced_at=body.last_synced_at,
        upserts=[u.model_dump() for u in body.upserts],
        deletions=body.deletions,
    )
    return MemorySyncResponse(**result)


@router.get(
    "/export",
    dependencies=[Depends(enforce_memory_rate_limit)],
    summary="Export all user memories and privacy settings as portable JSON",
)
async def export_memories(
    user: Annotated[AuthenticatedUser, Depends(require_authenticated_user)],
    service: Annotated[MemoryEngineService, Depends(get_memory_service)],
) -> dict[str, Any]:
    return await service.export_user_data(user)


@router.patch(
    "/{memory_id}",
    response_model=MemoryRecord,
    dependencies=[Depends(enforce_memory_rate_limit)],
    summary="Edit or pin/unpin a user-owned memory",
)
async def update_memory(
    memory_id: str,
    body: UpdateMemoryRequest,
    user: Annotated[AuthenticatedUser, Depends(require_authenticated_user)],
    service: Annotated[MemoryEngineService, Depends(get_memory_service)],
) -> MemoryRecord:
    return await service.update_memory(
        user,
        memory_id,
        title=body.title,
        content=body.content,
        category=body.category,
        tags=body.tags,
        importance=body.importance,
        pinned=body.pinned,
        status=body.status,
        explicit_confirmed=body.explicit_confirmed,
    )


@router.delete(
    "/{memory_id}",
    response_model=DeleteMemoryResponse,
    dependencies=[Depends(enforce_memory_rate_limit)],
    summary="Delete a specific user-owned memory record",
)
async def delete_memory(
    memory_id: str,
    user: Annotated[AuthenticatedUser, Depends(require_authenticated_user)],
    service: Annotated[MemoryEngineService, Depends(get_memory_service)],
) -> DeleteMemoryResponse:
    await service.delete_memory(user, memory_id)
    return DeleteMemoryResponse(deleted=True, deleted_count=1)


@router.delete(
    "",
    response_model=DeleteMemoryResponse,
    dependencies=[Depends(enforce_memory_rate_limit)],
    summary="Delete all user memories when explicitly confirmed (confirm=true)",
)
async def delete_all_memories(
    user: Annotated[AuthenticatedUser, Depends(require_authenticated_user)],
    service: Annotated[MemoryEngineService, Depends(get_memory_service)],
    confirm: bool = Query(default=False),
) -> DeleteMemoryResponse:
    count = await service.delete_all_memories(user, confirm=confirm)
    return DeleteMemoryResponse(deleted=True, deleted_count=count)
