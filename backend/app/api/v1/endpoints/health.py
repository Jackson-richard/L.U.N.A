"""Health check endpoints."""

from datetime import datetime, timezone
from typing import Annotated

from fastapi import APIRouter, Depends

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
