"""Versioned Proactive Engine API endpoints."""

from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, Depends

from app.api.schemas.proactive import (
    ProactiveComposeRequest,
    ProactiveComposeResponse,
    ProactiveStatusResponse,
)
from app.core.auth import AuthenticatedUser, get_optional_authenticated_user
from app.core.config import Settings, get_settings
from app.core.security import enforce_proactive_rate_limit, verify_dev_access
from app.engines.memory.service import MemoryEngineService
from app.engines.proactive.service import ProactiveMessageService

router = APIRouter(prefix="/proactive", tags=["proactive"])


def get_proactive_service(
    settings: Annotated[Settings, Depends(get_settings)],
) -> ProactiveMessageService:
    """Dependency returning a configured ProactiveMessageService."""
    return ProactiveMessageService(settings=settings)


@router.get(
    "/status",
    response_model=ProactiveStatusResponse,
    dependencies=[Depends(verify_dev_access)],
    summary="Proactive Engine readiness and composition capabilities",
)
def get_proactive_status(
    service: Annotated[ProactiveMessageService, Depends(get_proactive_service)],
) -> ProactiveStatusResponse:
    """Return Proactive Engine status without exposing API credentials."""
    return service.get_status()


@router.post(
    "/compose",
    response_model=ProactiveComposeResponse,
    dependencies=[Depends(verify_dev_access), Depends(enforce_proactive_rate_limit)],
    summary="Generate a concise proactive check-in, briefing, or evening review message",
)
async def compose_proactive_message(
    body: ProactiveComposeRequest,
    service: Annotated[ProactiveMessageService, Depends(get_proactive_service)],
    settings: Annotated[Settings, Depends(get_settings)],
    auth_user: Annotated[AuthenticatedUser | None, Depends(get_optional_authenticated_user)] = None,
) -> ProactiveComposeResponse:
    """Compose a natural-language proactive message from observed task context."""
    if auth_user is not None and not body.context.memory_context:
        query = f"{body.event_type} {body.focus_task_title or ''} {body.reason}".strip()
        memory_ctx = await MemoryEngineService(settings=settings).build_prompt_context(
            auth_user, query=query, max_items=5
        )
        if memory_ctx:
            body.context.memory_context = memory_ctx
    return await service.compose(body)
