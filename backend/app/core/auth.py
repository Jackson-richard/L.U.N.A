"""Supabase Auth JWT verification and user isolation helpers."""

from __future__ import annotations

import hashlib
import time
from typing import Annotated

import httpx
from fastapi import Depends, Header
from pydantic import BaseModel

from app.core.config import Settings, get_settings
from app.core.errors import MemoryServiceNotConfiguredError, UnauthorizedError


class AuthenticatedUser(BaseModel):
    """Verified Supabase user derived from a validated Bearer JWT."""

    user_id: str
    email: str | None = None
    role: str = "authenticated"
    access_token: str = ""


# Short-lived verification cache keyed by SHA-256 of the raw JWT.
# Avoids hitting /auth/v1/user multiple times inside bursts while expiring quickly.
_TOKEN_CACHE: dict[str, tuple[float, AuthenticatedUser]] = {}
_CACHE_TTL_SECONDS = 30.0
_MAX_CACHE_ENTRIES = 128


def clear_auth_cache_for_testing() -> None:
    """Clear in-memory JWT verification cache (used in automated tests)."""
    _TOKEN_CACHE.clear()


def _extract_bearer_token(authorization: str | None) -> str | None:
    if not authorization:
        return None
    parts = authorization.strip().split(" ", 1)
    if len(parts) != 2 or parts[0].lower() != "bearer":
        return None
    token = parts[1].strip()
    return token or None


async def verify_supabase_token(
    token: str,
    settings: Settings,
    http_client: httpx.AsyncClient | None = None,
) -> AuthenticatedUser:
    """Validate a Supabase user JWT against Supabase Auth /auth/v1/user."""
    if not settings.is_supabase_configured or not settings.supabase_url:
        raise MemoryServiceNotConfiguredError("SUPABASE_URL or Supabase API key is not configured.")

    token_hash = hashlib.sha256(token.encode("utf-8")).hexdigest()
    now = time.monotonic()
    cached = _TOKEN_CACHE.get(token_hash)
    if cached is not None:
        expires_at, user = cached
        if now < expires_at:
            return user
        _TOKEN_CACHE.pop(token_hash, None)

    api_key = settings.effective_supabase_api_key or ""
    auth_url = f"{settings.supabase_url.rstrip('/')}/auth/v1/user"

    close_client = False
    client = http_client
    if client is None:
        client = httpx.AsyncClient(timeout=settings.supabase_timeout_seconds)
        close_client = True

    try:
        response = await client.get(
            auth_url,
            headers={
                "apikey": api_key,
                "Authorization": f"Bearer {token}",
            },
        )
    except httpx.HTTPError as exc:
        raise UnauthorizedError(
            f"Unable to verify authentication session with Supabase: {type(exc).__name__}"
        ) from exc
    finally:
        if close_client:
            await client.aclose()

    if response.status_code != 200:
        raise UnauthorizedError("Invalid or expired Supabase authentication token.")

    try:
        payload = response.json()
    except ValueError as exc:
        raise UnauthorizedError("Malformed authentication response from Supabase.") from exc

    user_id = str(payload.get("id") or "").strip()
    if not user_id:
        raise UnauthorizedError("Authenticated user claim missing user ID.")

    user = AuthenticatedUser(
        user_id=user_id,
        email=payload.get("email"),
        role=str(payload.get("role") or "authenticated"),
        access_token=token,
    )

    if len(_TOKEN_CACHE) >= _MAX_CACHE_ENTRIES:
        _TOKEN_CACHE.clear()
    _TOKEN_CACHE[token_hash] = (now + _CACHE_TTL_SECONDS, user)
    return user


async def require_authenticated_user(
    settings: Annotated[Settings, Depends(get_settings)],
    authorization: str | None = Header(default=None),
) -> AuthenticatedUser:
    """Enforce verified Supabase user JWT on personal memory endpoints.

    Note: X-Luna-Dev-Token NEVER substitutes for verified user ownership.
    """
    token = _extract_bearer_token(authorization)
    if not token:
        raise UnauthorizedError(
            "Authorization: Bearer <supabase_access_token> header is required."
        )
    return await verify_supabase_token(token=token, settings=settings)


async def get_optional_authenticated_user(
    settings: Annotated[Settings, Depends(get_settings)],
    authorization: str | None = Header(default=None),
) -> AuthenticatedUser | None:
    """Resolve Supabase user if Bearer token is supplied; otherwise return None cleanly."""
    token = _extract_bearer_token(authorization)
    if not token or not settings.is_supabase_configured:
        return None
    return await verify_supabase_token(token=token, settings=settings)
