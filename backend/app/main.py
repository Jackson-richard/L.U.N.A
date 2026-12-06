"""L.U.N.A. FastAPI application entry point."""

from __future__ import annotations

import re
import time
import uuid
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

from fastapi import FastAPI, Request, Response
from fastapi.middleware.cors import CORSMiddleware

from app.api.router import build_root_router
from app.core.config import Settings, get_settings
from app.core.errors import register_exception_handlers
from app.core.logging import configure_logging, get_logger

logger = get_logger("luna.main")


@asynccontextmanager
async def lifespan(app: FastAPI) -> AsyncIterator[None]:
    """Validate production readiness and emit structured lifecycle logs."""
    settings: Settings = app.state.settings
    missing_prod = [
        name
        for name, present in (
            ("GEMINI_API_KEY", bool((settings.gemini_api_key or "").strip())),
            ("FISH_AUDIO_API_KEY", bool((settings.fish_audio_api_key or "").strip())),
            ("SUPABASE_URL", bool((settings.supabase_url or "").strip())),
        )
        if not present
    ]
    if missing_prod and settings.luna_env.lower() == "production":
        logger.warning(
            "L.U.N.A. production backend missing required configuration keys",
            extra={"missing_keys": missing_prod},
        )
    logger.info(
        "L.U.N.A. backend starting",
        extra={
            "environment": settings.luna_env,
            "version": settings.luna_app_version,
            "api_v1_prefix": settings.luna_api_v1_prefix,
        },
    )
    yield
    streaming_service = getattr(app.state, "voice_streaming_service", None)
    if streaming_service is not None:
        streaming_service.cleanup()
    logger.info("L.U.N.A. backend shutting down")


def create_app(settings: Settings | None = None) -> FastAPI:
    """Create and configure the FastAPI application instance."""
    resolved_settings = settings or get_settings()
    configure_logging(resolved_settings.luna_log_level)

    app = FastAPI(
        title=resolved_settings.luna_app_name,
        version=resolved_settings.luna_app_version,
        description="L.U.N.A. Phase 1 Backend Foundation",
        lifespan=lifespan,
    )
    app.state.settings = resolved_settings
    app.dependency_overrides[get_settings] = lambda: resolved_settings

    app.add_middleware(
        CORSMiddleware,
        allow_origins=resolved_settings.luna_cors_origins,
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
    )

    @app.middleware("http")
    async def request_logging_middleware(request: Request, call_next) -> Response:
        raw_id = request.headers.get("X-Request-ID") or ""
        safe_id = re.sub(r"[^a-zA-Z0-9._-]", "", raw_id)[:64]
        request_id = safe_id or str(uuid.uuid4())
        request.state.request_id = request_id
        started = time.perf_counter()
        response: Response | None = None
        try:
            response = await call_next(request)
            response.headers["X-Request-ID"] = request_id
            return response
        finally:
            duration_ms = round((time.perf_counter() - started) * 1000, 2)
            logger.info(
                "HTTP request completed",
                extra={
                    "request_id": request_id,
                    "method": request.method,
                    "path": request.url.path,
                    "status_code": response.status_code if response is not None else 500,
                    "duration_ms": duration_ms,
                },
            )

    register_exception_handlers(app)
    app.include_router(build_root_router(resolved_settings))
    return app


app = create_app()
