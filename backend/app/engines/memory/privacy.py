"""Privacy protection, secret scrubbing, and retention policy enforcement."""

from __future__ import annotations

import re
from datetime import datetime, timedelta, timezone
from typing import Literal

from pydantic import BaseModel

from app.core.errors import MemoryPrivacyBlockedError
from app.engines.memory.models import (
    MemoryCategory,
    MemoryPreferencesRecord,
    MemorySourceType,
)

# Strict credential / secret signatures that must NEVER be persisted in memory.
_SECRET_PATTERNS: tuple[tuple[str, re.Pattern[str]], ...] = (
    ("api_key_openai_or_anthropic", re.compile(r"\bsk-(?:proj-|ant-)?[A-Za-z0-9_-]{16,}\b")),
    ("api_key_google", re.compile(r"\bAIza[0-9A-Za-z_-]{20,}\b")),
    ("supabase_key", re.compile(r"\bsb_(?:secret|publishable)_[A-Za-z0-9_-]{12,}\b")),
    ("jwt_token", re.compile(r"\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b")),
    ("private_key_block", re.compile(r"-----BEGIN [A-Z ]*PRIVATE KEY-----")),
    (
        "explicit_password_or_secret",
        re.compile(
            r"(?i)\b(?:password|passcode|pin|otp|secret\s*key|access\s*token|api\s*key|cvv)\s*(?:is|=|:)\s*\S{3,}"
        ),
    ),
    ("payment_card", re.compile(r"\b(?:\d[ -]*?){13,16}\b")),
)

# Moderately sensitive life context requiring explicit user confirmation when configured.
_SENSITIVE_TOPIC_PATTERNS: tuple[re.Pattern[str], ...] = (
    re.compile(r"(?i)\b(?:ssn|social\s+security|aadhaar|passport\s+number|pan\s+card)\b"),
    re.compile(r"(?i)\b(?:bank\s+account|routing\s+number|ifsc|iban|salary|income\s+is)\b"),
    re.compile(r"(?i)\b(?:diagnosis|prescription|medication|medical\s+record)\b"),
)


class PrivacyInspectionResult(BaseModel):
    """Outcome of inspecting candidate text for secrets or sensitive domains."""

    allowed: bool
    is_credential: bool = False
    requires_confirmation: bool = False
    matched_rules: list[str] = []
    redacted_preview: str = ""


class MemoryPrivacyManager:
    """Enforces consent, credential scrubbing, category exclusions, and retention."""

    def inspect_text(
        self,
        text: str,
        *,
        require_sensitive_confirmation: bool = True,
        explicit_confirmed: bool = False,
    ) -> PrivacyInspectionResult:
        """Scan candidate content before persistence."""
        matched_secrets: list[str] = []
        for label, pattern in _SECRET_PATTERNS:
            if pattern.search(text):
                matched_secrets.append(label)

        if matched_secrets:
            return PrivacyInspectionResult(
                allowed=False,
                is_credential=True,
                requires_confirmation=False,
                matched_rules=matched_secrets,
                redacted_preview=self.sanitize_excerpt(text),
            )

        sensitive_hits = [p.pattern for p in _SENSITIVE_TOPIC_PATTERNS if p.search(text)]
        needs_confirm = bool(
            sensitive_hits and require_sensitive_confirmation and not explicit_confirmed
        )
        return PrivacyInspectionResult(
            allowed=not needs_confirm,
            is_credential=False,
            requires_confirmation=needs_confirm,
            matched_rules=["sensitive_personal_info"] if sensitive_hits else [],
            redacted_preview=self.sanitize_excerpt(text),
        )

    def assert_storage_allowed(
        self,
        *,
        title: str,
        content: str,
        category: MemoryCategory,
        source_type: MemorySourceType,
        prefs: MemoryPreferencesRecord,
        explicit_confirmed: bool = False,
    ) -> None:
        """Raise MemoryPrivacyBlockedError if preferences or privacy policy forbid storage."""
        if not prefs.memory_enabled:
            raise MemoryPrivacyBlockedError(
                "Long-term memory storage is currently disabled in your Privacy Settings.",
                reason="memory_disabled",
            )

        is_automatic = source_type in {"conversation", "voice", "proactive", "task_pattern"}
        if is_automatic and prefs.explicit_only_mode:
            raise MemoryPrivacyBlockedError(
                "Automatic memory capture is paused because Explicit-Only Mode is active.",
                reason="explicit_only_mode",
            )
        if is_automatic and not prefs.auto_extract_enabled:
            raise MemoryPrivacyBlockedError(
                "Automatic memory extraction is disabled in Privacy Settings.",
                reason="auto_extract_disabled",
            )

        if category in prefs.excluded_categories:
            raise MemoryPrivacyBlockedError(
                f"Category '{category}' is excluded in your Privacy Settings.",
                reason="category_excluded",
            )

        inspection = self.inspect_text(
            f"{title}\n{content}",
            require_sensitive_confirmation=prefs.require_sensitive_confirmation,
            explicit_confirmed=explicit_confirmed,
        )
        if inspection.is_credential:
            raise MemoryPrivacyBlockedError(
                "For your security, passwords, PINs, OTPs, payment cards, and API keys "
                "cannot be stored in memory.",
                reason="credential_detected",
            )
        if inspection.requires_confirmation:
            raise MemoryPrivacyBlockedError(
                "This memory touches sensitive personal/financial/health details and requires "
                "explicit confirmation before saving.",
                reason="sensitive_confirmation_required",
            )

    def sanitize_excerpt(self, text: str | None, max_chars: int = 320) -> str:
        """Redact potential secrets from stored excerpts and logs."""
        if not text:
            return ""
        cleaned = text.strip()
        for _, pattern in _SECRET_PATTERNS:
            cleaned = pattern.sub("[REDACTED]", cleaned)
        if len(cleaned) > max_chars:
            return cleaned[: max_chars - 3].rstrip() + "..."
        return cleaned

    def compute_expiry_iso(
        self,
        prefs: MemoryPreferencesRecord,
        *,
        pinned: bool = False,
        category: MemoryCategory = "SEMANTIC",
        now: datetime | None = None,
    ) -> str | None:
        """Compute retention expiration timestamp unless pinned or retention is unlimited."""
        if prefs.retention_days is None or pinned or category == "INSTRUCTION":
            return None
        base = now or datetime.now(timezone.utc)
        return (base + timedelta(days=prefs.retention_days)).isoformat()

    @staticmethod
    def summarize_policy(
        prefs: MemoryPreferencesRecord,
    ) -> Literal["disabled", "explicit_only", "auto"]:
        if not prefs.memory_enabled:
            return "disabled"
        if prefs.explicit_only_mode or not prefs.auto_extract_enabled:
            return "explicit_only"
        return "auto"
