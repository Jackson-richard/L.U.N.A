"""API v1 router registration."""

from fastapi import APIRouter

from app.api.v1.endpoints import cognitive, engines, health, memory, proactive, voice, workflow

api_v1_router = APIRouter()
api_v1_router.include_router(health.router)
api_v1_router.include_router(engines.router)
api_v1_router.include_router(cognitive.router)
api_v1_router.include_router(memory.router)
api_v1_router.include_router(voice.router)
api_v1_router.include_router(proactive.router)
api_v1_router.include_router(workflow.router)
