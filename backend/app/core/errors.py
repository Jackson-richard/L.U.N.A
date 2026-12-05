"""Centralized application exceptions and FastAPI error handlers."""

from __future__ import annotations

from typing import Any

from fastapi import FastAPI, Request, status
from fastapi.encoders import jsonable_encoder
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
    """Raised when an unimplemented engine capability is invoked."""

    def __init__(self, engine_name: str, capability: str) -> None:
        super().__init__(
            message=(
                f"Engine '{engine_name}' capability '{capability}' is not implemented yet."
            ),
            code="ENGINE_NOT_IMPLEMENTED",
            status_code=status.HTTP_501_NOT_IMPLEMENTED,
            details={"engine": engine_name, "capability": capability},
        )


class UnauthorizedError(LunaAppError):
    """Raised when development API authentication fails."""

    def __init__(self, message: str = "Missing or invalid LUNA development token.") -> None:
        super().__init__(
            message=message,
            code="UNAUTHORIZED",
            status_code=status.HTTP_401_UNAUTHORIZED,
        )


class RateLimitExceededError(LunaAppError):
    """Raised when cognitive request rate limit is exceeded."""

    def __init__(self, retry_after_seconds: int) -> None:
        super().__init__(
            message="Rate limit exceeded. Please wait briefly before sending another message.",
            code="RATE_LIMIT_EXCEEDED",
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            details={"retry_after_seconds": retry_after_seconds},
        )


class CognitiveNotConfiguredError(LunaAppError):
    """Raised when GEMINI_API_KEY is missing."""

    def __init__(self) -> None:
        super().__init__(
            message="Cognitive Engine is not configured: GEMINI_API_KEY is missing.",
            code="GEMINI_NOT_CONFIGURED",
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
        )


class CognitiveAuthError(LunaAppError):
    """Raised when Gemini rejects the configured API credentials."""

    def __init__(self) -> None:
        super().__init__(
            message="Gemini API credentials were rejected. Verify GEMINI_API_KEY on the backend.",
            code="GEMINI_AUTH_ERROR",
            status_code=status.HTTP_502_BAD_GATEWAY,
        )


class CognitiveQuotaError(LunaAppError):
    """Raised when Gemini API quota or upstream rate limit is exhausted."""

    def __init__(self) -> None:
        super().__init__(
            message="Gemini API quota or rate limit was reached. Please try again shortly.",
            code="GEMINI_QUOTA_EXCEEDED",
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
        )


class CognitiveModelUnavailableError(LunaAppError):
    """Raised when configured Gemini models are unavailable."""

    def __init__(self, model: str) -> None:
        super().__init__(
            message=f"Configured Gemini model '{model}' is unavailable.",
            code="GEMINI_MODEL_UNAVAILABLE",
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            details={"model": model},
        )


class CognitiveTimeoutError(LunaAppError):
    """Raised when Gemini API does not respond within the configured timeout."""

    def __init__(self, timeout_seconds: float) -> None:
        super().__init__(
            message="LUNA took too long to respond. Please retry.",
            code="GEMINI_TIMEOUT",
            status_code=status.HTTP_504_GATEWAY_TIMEOUT,
            details={"timeout_seconds": timeout_seconds},
        )


class CognitiveInvalidResponseError(LunaAppError):
    """Raised when Gemini returns malformed output or invalid tool arguments."""

    def __init__(self, message: str = "Received an invalid response from the AI model.") -> None:
        super().__init__(
            message=message,
            code="GEMINI_INVALID_RESPONSE",
            status_code=status.HTTP_502_BAD_GATEWAY,
        )


class VoiceNotConfiguredError(LunaAppError):
    """Raised when FISH_AUDIO_API_KEY is missing."""

    def __init__(self) -> None:
        super().__init__(
            message="Voice Engine is not configured: FISH_AUDIO_API_KEY is missing.",
            code="VOICE_NOT_CONFIGURED",
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
        )


class VoiceAuthError(LunaAppError):
    """Raised when Fish Audio rejects API credentials."""

    def __init__(self) -> None:
        super().__init__(
            message="Fish Audio rejected API credentials. Verify FISH_AUDIO_API_KEY.",
            code="FISH_AUDIO_AUTH_ERROR",
            status_code=status.HTTP_502_BAD_GATEWAY,
        )


class VoiceCreditExhaustedError(LunaAppError):
    """Raised when Fish Audio returns 402 insufficient credit."""

    def __init__(self, message: str | None = None) -> None:
        super().__init__(
            message=message or "Fish Audio API credit is exhausted for the configured model.",
            code="FISH_AUDIO_CREDIT_EXHAUSTED",
            status_code=status.HTTP_402_PAYMENT_REQUIRED,
        )


class VoiceRateLimitError(LunaAppError):
    """Raised when Fish Audio rate limit is hit."""

    def __init__(self) -> None:
        super().__init__(
            message="Fish Audio rate limit reached. Please retry shortly.",
            code="FISH_AUDIO_RATE_LIMITED",
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
        )


class VoiceTimeoutError(LunaAppError):
    """Raised when Fish Audio synthesis exceeds timeout."""

    def __init__(self, timeout_seconds: float) -> None:
        super().__init__(
            message="Voice synthesis timed out while waiting for Fish Audio.",
            code="FISH_AUDIO_TIMEOUT",
            status_code=status.HTTP_504_GATEWAY_TIMEOUT,
            details={"timeout_seconds": timeout_seconds},
        )


class VoiceInvalidAudioError(LunaAppError):
    """Raised when Fish Audio returns empty or malformed audio."""

    def __init__(self, message: str = "Received invalid audio data from Fish Audio.") -> None:
        super().__init__(
            message=message,
            code="FISH_AUDIO_INVALID_AUDIO",
            status_code=status.HTTP_502_BAD_GATEWAY,
        )


class VoiceUpstreamError(LunaAppError):
    """Raised on unexpected Fish Audio service failure."""

    def __init__(self, message: str = "Fish Audio synthesis failed.") -> None:
        super().__init__(
            message=message,
            code="FISH_AUDIO_UPSTREAM_ERROR",
            status_code=status.HTTP_502_BAD_GATEWAY,
        )


class MemoryServiceNotConfiguredError(LunaAppError):
    """Raised when Supabase or embedding configuration is missing."""

    def __init__(self, detail: str | None = None) -> None:
        super().__init__(
            message="Memory Engine cloud persistence is not configured on the backend.",
            code="MEMORY_NOT_CONFIGURED",
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            details={"reason": detail} if detail else None,
        )


class MemorySchemaNotReadyError(LunaAppError):
    """Raised when required Supabase tables or RPCs have not been migrated yet."""

    def __init__(self, detail: str | None = None) -> None:
        super().__init__(
            message=(
                "Supabase memory schema is not initialized yet. Apply "
                "backend/supabase/migrations/20261206_001_phase6_memory_schema.sql."
            ),
            code="MEMORY_SCHEMA_NOT_READY",
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            details={"reason": detail} if detail else None,
        )


class MemoryPrivacyBlockedError(LunaAppError):
    """Raised when storage violates privacy rules, disabled toggles, or secret scrubbing."""

    def __init__(self, message: str, reason: str | None = None) -> None:
        super().__init__(
            message=message,
            code="MEMORY_PRIVACY_BLOCKED",
            status_code=status.HTTP_403_FORBIDDEN,
            details={"reason": reason} if reason else None,
        )


class MemoryNotFoundError(LunaAppError):
    """Raised when a requested user-owned memory record does not exist."""

    def __init__(self, memory_id: str) -> None:
        super().__init__(
            message=f"Memory '{memory_id}' was not found.",
            code="MEMORY_NOT_FOUND",
            status_code=status.HTTP_404_NOT_FOUND,
            details={"memory_id": memory_id},
        )


class MemoryUpstreamError(LunaAppError):
    """Raised on unexpected Supabase PostgREST or embedding upstream failure."""

    def __init__(self, message: str, status_code: int = status.HTTP_502_BAD_GATEWAY) -> None:
        super().__init__(
            message=message,
            code="MEMORY_UPSTREAM_ERROR",
            status_code=status_code,
        )


class WorkflowValidationError(LunaAppError):
    """Raised when a workflow plan fails schema, depth, or action validation."""

    def __init__(self, message: str, issues: list[str] | None = None) -> None:
        super().__init__(
            message=message,
            code="WORKFLOW_VALIDATION_ERROR",
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            details={"issues": issues} if issues else None,
        )


class WorkflowSecurityError(LunaAppError):
    """Raised when a workflow requests disallowed, unsafe, or unapproved execution."""

    def __init__(self, message: str, reason: str | None = None) -> None:
        super().__init__(
            message=message,
            code="WORKFLOW_SECURITY_ERROR",
            status_code=status.HTTP_403_FORBIDDEN,
            details={"reason": reason} if reason else None,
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
        headers: dict[str, str] = {}
        retry_after = exc.details.get("retry_after_seconds")
        if exc.status_code == status.HTTP_429_TOO_MANY_REQUESTS and retry_after is not None:
            headers["Retry-After"] = str(retry_after)
        return JSONResponse(
            status_code=exc.status_code,
            headers=headers,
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
        safe_errors = jsonable_encoder(exc.errors())
        logger.info(
            "Request validation failed",
            extra={"path": request.url.path, "error_count": len(safe_errors)},
        )
        return JSONResponse(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            content=_error_payload(
                code="VALIDATION_ERROR",
                message="Request payload or query parameters failed validation.",
                request=request,
                details=safe_errors,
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
