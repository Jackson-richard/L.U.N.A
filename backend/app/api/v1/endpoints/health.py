"""Health and readiness check endpoints."""

from datetime import datetime, timezone
from typing import Annotated, Any

from fastapi import APIRouter, Depends, Response, status

from app.api.schemas import HealthResponse
from app.core.config import Settings, get_settings

router = APIRouter(tags=["health"])


@router.get("/health", response_model=HealthResponse, summary="Service health check")
def health_check(
    settings: Annotated[Settings, Depends(get_settings)],
) -> HealthResponse:
    """Return service status, version, environment, and UTC timestamp."""
    return HealthResponse(
        status="ok",
        service=settings.luna_app_name,
        version=settings.luna_app_version,
        environment=settings.luna_env,
        phase=1,
        timestamp=datetime.now(timezone.utc).isoformat(),
    )


@router.get("/ready", summary="Production readiness check")
def readiness_check(
    settings: Annotated[Settings, Depends(get_settings)],
    response: Response,
) -> dict[str, Any]:
    """Verify non-secret dependency readiness before serving production traffic."""
    gemini_ready = bool((settings.gemini_api_key or "").strip())
    fish_ready = bool((settings.fish_audio_api_key or "").strip())
    supabase_ready = settings.is_supabase_configured
    all_ready = gemini_ready and fish_ready and supabase_ready

    if settings.luna_env.lower() == "production" and not all_ready:
        response.status_code = status.HTTP_503_SERVICE_UNAVAILABLE

    return {
        "status": "ready" if all_ready else "degraded",
        "service": settings.luna_app_name,
        "version": settings.luna_app_version,
        "environment": settings.luna_env,
        "phase": 9,
        "checks": {
            "gemini_configured": gemini_ready,
            "fish_audio_configured": fish_ready,
            "supabase_configured": supabase_ready,
        },
        "timestamp": datetime.now(timezone.utc).isoformat(),
    }
