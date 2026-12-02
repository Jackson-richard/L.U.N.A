"""Top-level API router."""

from fastapi import APIRouter

from app.api.v1.endpoints.health import router as health_router
from app.api.v1.router import api_v1_router
from app.core.config import Settings


def build_root_router(settings: Settings) -> APIRouter:
    """Construct root router with unversioned /health and versioned /api/v1 routes."""
    router = APIRouter()
    router.include_router(health_router)
    router.include_router(api_v1_router, prefix=settings.luna_api_v1_prefix)
    return router
