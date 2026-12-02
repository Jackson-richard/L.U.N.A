"""Centralized application exceptions and FastAPI error handlers."""

from __future__ import annotations

from typing import Any

from fastapi import FastAPI, Request, status
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse

from app.core.logging import get_logger

logger = get_logger("luna.errors")


class LunaAppError(Exception):
    """Base domain exception for predictable, structured API error responses."""

    def __init__(
        self,
        message: str,
        *,
        code: str = "LUNA_INTERNAL_ERROR",
        status_code: int = status.HTTP_500_INTERNAL_SERVER_ERROR,
        details: dict[str, Any] | None = None,
    ) -> None:
        super().__init__(message)
        self.message = message
        self.code = code
        self.status_code = status_code
        self.details = details or {}


class EngineNotImplementedError(LunaAppError):
    """Raised when a Phase 2+ engine capability is invoked in Phase 1."""

    def __init__(self, engine_name: str, capability: str) -> None:
        super().__init__(
            message=(
                f"Engine '{engine_name}' capability '{capability}' is not implemented in Phase 1."
            ),
            code="ENGINE_NOT_IMPLEMENTED",
            status_code=status.HTTP_501_NOT_IMPLEMENTED,
            details={"engine": engine_name, "capability": capability, "phase": 1},
        )


def _error_payload(
    *,
    code: str,
    message: str,
    request: Request,
    details: Any = None,
) -> dict[str, Any]:
    request_id = getattr(request.state, "request_id", None)
    return {
        "error": {
            "code": code,
            "message": message,
            "details": details,
            "path": request.url.path,
            "request_id": request_id,
        }
    }


def register_exception_handlers(app: FastAPI) -> None:
    """Attach centralized exception handlers to the FastAPI instance."""

    @app.exception_handler(LunaAppError)
    async def handle_luna_app_error(request: Request, exc: LunaAppError) -> JSONResponse:
        logger.warning(
            "Application error occurred",
            extra={
                "code": exc.code,
                "status_code": exc.status_code,
                "path": request.url.path,
                "details": exc.details,
            },
        )
        return JSONResponse(
            status_code=exc.status_code,
            content=_error_payload(
                code=exc.code,
                message=exc.message,
                request=request,
                details=exc.details,
            ),
        )

    @app.exception_handler(RequestValidationError)
    async def handle_validation_error(
        request: Request, exc: RequestValidationError
    ) -> JSONResponse:
        logger.info(
            "Request validation failed",
            extra={"path": request.url.path, "errors": exc.errors()},
        )
        return JSONResponse(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            content=_error_payload(
                code="VALIDATION_ERROR",
                message="Request payload or query parameters failed validation.",
                request=request,
                details=exc.errors(),
            ),
        )

    @app.exception_handler(Exception)
    async def handle_unexpected_error(request: Request, exc: Exception) -> JSONResponse:
        logger.exception(
            "Unhandled server exception",
            extra={"path": request.url.path, "exception_type": type(exc).__name__},
        )
        return JSONResponse(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            content=_error_payload(
                code="INTERNAL_SERVER_ERROR",
                message="An unexpected error occurred.",
                request=request,
            ),
        )
