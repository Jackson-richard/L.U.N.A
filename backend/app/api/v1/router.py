"""API v1 router registration."""

from fastapi import APIRouter

from app.api.v1.endpoints import engines, health

api_v1_router = APIRouter()
api_v1_router.include_router(health.router)
api_v1_router.include_router(engines.router)
