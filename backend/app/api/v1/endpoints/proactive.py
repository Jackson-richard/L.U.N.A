"""Versioned Proactive Engine API endpoints."""

from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, Depends

from app.api.schemas.proactive import (
    ProactiveComposeRequest,
    ProactiveComposeResponse,
    ProactiveStatusResponse,
)
from app.core.config import Settings, get_settings
from app.core.security import enforce_proactive_rate_limit, verify_dev_access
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
) -> ProactiveComposeResponse:
    """Compose a natural-language proactive message from observed task context."""
    return await service.compose(body)
