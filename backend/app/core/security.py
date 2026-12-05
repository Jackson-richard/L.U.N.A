"""Development access control and sliding-window rate limiting."""

from __future__ import annotations

import hmac
import math
import time
from collections import defaultdict, deque
from typing import Annotated

from fastapi import Depends, Header, Request

from app.core.config import Settings, get_settings
from app.core.errors import RateLimitExceededError, UnauthorizedError


class SlidingWindowRateLimiter:
    """In-memory per-client sliding-window rate limiter."""

    def __init__(self) -> None:
        self._buckets: dict[str, deque[float]] = defaultdict(deque)

    def check(self, key: str, max_requests: int, window_seconds: int) -> None:
        now = time.monotonic()
        cutoff = now - window_seconds
        bucket = self._buckets[key]
        while bucket and bucket[0] <= cutoff:
            bucket.popleft()
        if len(bucket) >= max_requests:
            retry_after = max(1, math.ceil(bucket[0] + window_seconds - now))
            raise RateLimitExceededError(retry_after_seconds=retry_after)
        bucket.append(now)

        # Periodically prune stale empty buckets to avoid unbounded key growth.
        if len(self._buckets) > 512:
            stale_keys = [
                k for k, dq in self._buckets.items() if k != key and (not dq or dq[-1] <= cutoff)
            ]
            for stale_key in stale_keys:
                self._buckets.pop(stale_key, None)

    def clear(self) -> None:
        self._buckets.clear()


cognitive_rate_limiter = SlidingWindowRateLimiter()
voice_rate_limiter = SlidingWindowRateLimiter()
proactive_rate_limiter = SlidingWindowRateLimiter()
memory_rate_limiter = SlidingWindowRateLimiter()
workflow_rate_limiter = SlidingWindowRateLimiter()


def verify_dev_access(
    settings: Annotated[Settings, Depends(get_settings)],
    x_luna_token: Annotated[str | None, Header(alias="X-Luna-Token")] = None,
    authorization: Annotated[str | None, Header(alias="Authorization")] = None,
) -> None:
    """Validate LUNA_DEV_TOKEN when configured (fail closed outside dev/test environments)."""
    expected = (settings.luna_dev_token or "").strip()
    if not expected:
        if settings.luna_env.lower() in {"development", "test", "local"}:
            return
        raise UnauthorizedError("LUNA_DEV_TOKEN must be configured outside development.")

    candidate = (x_luna_token or "").strip()
    if not candidate and authorization and authorization.lower().startswith("bearer "):
        candidate = authorization[7:].strip()

    if not candidate or not hmac.compare_digest(candidate, expected):
        raise UnauthorizedError()


def verify_ws_dev_token(
    settings: Settings,
    token: str | None,
    authorization: str | None = None,
) -> bool:
    """Validate LUNA_DEV_TOKEN for WebSocket connections."""
    expected = (settings.luna_dev_token or "").strip()
    if not expected:
        return settings.luna_env.lower() in {"development", "test", "local"}
    candidate = (token or "").strip()
    if not candidate and authorization and authorization.lower().startswith("bearer "):
        candidate = authorization[7:].strip()
    return bool(candidate and hmac.compare_digest(candidate, expected))


def enforce_cognitive_rate_limit(
    request: Request,
    settings: Annotated[Settings, Depends(get_settings)],
) -> None:
    """Apply per-client rate limiting on cognitive endpoints."""
    client_ip = request.client.host if request.client else "unknown"
    cognitive_rate_limiter.check(
        key=f"cognitive:{client_ip}",
        max_requests=settings.cognitive_rate_limit_requests,
        window_seconds=settings.cognitive_rate_limit_window_seconds,
    )


def enforce_voice_rate_limit(
    request: Request,
    settings: Annotated[Settings, Depends(get_settings)],
) -> None:
    """Apply per-client rate limiting on voice endpoints."""
    client_ip = request.client.host if request.client else "unknown"
    voice_rate_limiter.check(
        key=f"voice:{client_ip}",
        max_requests=settings.voice_rate_limit_requests,
        window_seconds=settings.voice_rate_limit_window_seconds,
    )


def enforce_proactive_rate_limit(
    request: Request,
    settings: Annotated[Settings, Depends(get_settings)],
) -> None:
    """Apply strict per-client rate limiting on proactive AI composition endpoints."""
    client_ip = request.client.host if request.client else "unknown"
    proactive_rate_limiter.check(
        key=f"proactive:{client_ip}",
        max_requests=settings.proactive_rate_limit_requests,
        window_seconds=settings.proactive_rate_limit_window_seconds,
    )


def enforce_memory_rate_limit(
    request: Request,
    settings: Annotated[Settings, Depends(get_settings)],
) -> None:
    """Apply per-client rate limiting on Memory Engine endpoints."""
    client_ip = request.client.host if request.client else "unknown"
    memory_rate_limiter.check(
        key=f"memory:{client_ip}",
        max_requests=settings.memory_rate_limit_requests,
        window_seconds=settings.memory_rate_limit_window_seconds,
    )


def enforce_workflow_rate_limit(
    request: Request,
    settings: Annotated[Settings, Depends(get_settings)],
) -> None:
    """Apply per-client rate limiting on Workflow Engine endpoints."""
    client_ip = request.client.host if request.client else "unknown"
    workflow_rate_limiter.check(
        key=f"workflow:{client_ip}",
        max_requests=settings.workflow_rate_limit_requests,
        window_seconds=settings.workflow_rate_limit_window_seconds,
    )
