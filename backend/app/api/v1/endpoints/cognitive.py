"""Versioned Cognitive Engine API endpoints."""

from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, Depends
from fastapi.responses import StreamingResponse

from app.api.schemas.cognitive import (
    ChatRequest,
    CognitiveChatResponse,
    CognitiveStatusResponse,
    ToolResultRequest,
)
from app.core.auth import AuthenticatedUser, get_optional_authenticated_user
from app.core.config import Settings, get_settings
from app.core.security import enforce_cognitive_rate_limit, verify_dev_access
from app.engines.cognitive.service import CognitiveEngineService
from app.engines.memory.service import MemoryEngineService

router = APIRouter(prefix="/cognitive", tags=["cognitive"])


def get_cognitive_service(
    settings: Annotated[Settings, Depends(get_settings)],
) -> CognitiveEngineService:
    """Dependency returning a configured CognitiveEngineService."""
    return CognitiveEngineService(settings=settings)


@router.get(
    "/status",
    response_model=CognitiveStatusResponse,
    summary="Cognitive Engine readiness and capabilities",
)
def get_cognitive_status(
    service: Annotated[CognitiveEngineService, Depends(get_cognitive_service)],
) -> CognitiveStatusResponse:
    """Return Cognitive Engine configuration readiness without exposing credentials."""
    return service.get_status()


@router.post(
    "/chat",
    response_model=CognitiveChatResponse,
    dependencies=[Depends(verify_dev_access), Depends(enforce_cognitive_rate_limit)],
    summary="Send a user message and context snapshot to L.U.N.A. Cognitive Engine",
)
async def cognitive_chat(
    request: ChatRequest,
    service: Annotated[CognitiveEngineService, Depends(get_cognitive_service)],
    settings: Annotated[Settings, Depends(get_settings)],
    auth_user: Annotated[AuthenticatedUser | None, Depends(get_optional_authenticated_user)] = None,
):
    """Process a conversation turn via Gemini (JSON or SSE stream when stream=true)."""
    if auth_user is not None and not request.context.memory_context:
        memory_ctx = await MemoryEngineService(settings=settings).build_prompt_context(
            auth_user, query=request.message, max_items=7
        )
        if memory_ctx:
            request.context.memory_context = memory_ctx

    if request.stream:
        service.ensure_configured()
        return StreamingResponse(
            service.stream_chat(request),
            media_type="text/event-stream",
            headers={
                "Cache-Control": "no-cache",
                "Connection": "keep-alive",
            },
        )
    return await service.chat(request)


@router.post(
    "/tool-result",
    response_model=CognitiveChatResponse,
    dependencies=[Depends(verify_dev_access), Depends(enforce_cognitive_rate_limit)],
    summary="Submit client-side SQLite tool execution results back to Gemini",
)
async def submit_cognitive_tool_result(
    request: ToolResultRequest,
    service: Annotated[CognitiveEngineService, Depends(get_cognitive_service)],
) -> CognitiveChatResponse:
    """Complete a pending tool-calling turn with actual Task Engine execution results."""
    return await service.submit_tool_results(request)
