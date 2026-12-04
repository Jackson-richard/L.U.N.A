"""Backend Proactive Engine natural-language message generator (Phase 5)."""

from __future__ import annotations

import asyncio
from collections.abc import Callable
from typing import Any

from google import genai
from google.genai import errors as genai_errors
from google.genai import types

from app.api.schemas.proactive import (
    PersonalityIntensityLiteral,
    ProactiveComposeRequest,
    ProactiveComposeResponse,
    ProactiveStatusResponse,
)
from app.core.config import Settings
from app.core.errors import (
    CognitiveAuthError,
    CognitiveInvalidResponseError,
    CognitiveModelUnavailableError,
    CognitiveNotConfiguredError,
    CognitiveQuotaError,
    CognitiveTimeoutError,
    LunaAppError,
)
from app.engines.cognitive.context_builder import build_context_block
from app.engines.cognitive.personality import build_luna_system_instruction

SUPPORTED_PROACTIVE_EVENTS = (
    "DAILY_BRIEFING_DUE",
    "DAILY_REVIEW_DUE",
    "DEADLINE_APPROACHING",
    "TASK_OVERDUE",
    "MULTIPLE_TASKS_OVERDUE",
    "ALL_DAILY_TASKS_COMPLETED",
    "USER_ACTIVE_LATE",
    "FOLLOW_UP_DUE",
)

_INTENSITY_GUIDANCE: dict[PersonalityIntensityLiteral, str] = {
    "subtle": "Keep it extra concise, calm, and understated (1 short sentence).",
    "balanced": "Keep it warm, natural, practical, and friendly (1 to 2 short sentences).",
    "engaged": (
        "Be warmly encouraging and conversational, yet brief and grounded (2 sentences max)."
    ),
}


def _classify_gemini_error(exc: genai_errors.APIError, model: str) -> LunaAppError:
    code = getattr(exc, "code", None)
    if code in (401, 403):
        return CognitiveAuthError()
    if code == 429:
        return CognitiveQuotaError()
    if code == 404:
        return CognitiveModelUnavailableError(model)
    return CognitiveModelUnavailableError(model)


class ProactiveMessageService:
    """Generates brief, honest, context-aware proactive messages via Gemini."""

    def __init__(
        self,
        settings: Settings,
        client_factory: Callable[[str], Any] | None = None,
    ) -> None:
        self._settings = settings
        self._client_factory = client_factory

    def _get_client(self) -> genai.Client:
        api_key = (self._settings.gemini_api_key or "").strip()
        if not api_key:
            raise CognitiveNotConfiguredError()
        if self._client_factory is not None:
            return self._client_factory(api_key)
        return genai.Client(api_key=api_key)

    def get_status(self) -> ProactiveStatusResponse:
        configured = bool((self._settings.gemini_api_key or "").strip())
        return ProactiveStatusResponse(
            status="ready" if configured else "local_fallback",
            ai_configured=configured,
            model=self._settings.gemini_model,
            fallback_model=self._settings.gemini_fallback_model,
            supported_events=list(SUPPORTED_PROACTIVE_EVENTS),
        )

    async def compose(self, request: ProactiveComposeRequest) -> ProactiveComposeResponse:
        client = self._get_client()
        base_instruction = build_luna_system_instruction(request.language_preference)
        intensity_rule = _INTENSITY_GUIDANCE.get(
            request.personality_intensity, _INTENSITY_GUIDANCE["balanced"]
        )

        proactive_instruction = (
            f"{base_instruction}\n\n"
            "Proactive Check-in Rules (STRICT):\n"
            f"- {intensity_rule}\n"
            "- Write plain spoken prose only (no Markdown bullets, asterisks, or hashtags).\n"
            "- Never use guilt, scolding, or commanding language.\n"
            "- Never claim to know the user's mood, sleep quality, or off-app activity.\n"
            "- Suggest actions softly; do not claim any task was already modified."
        )

        context_block = build_context_block(request.context)
        prior_block = (
            ", ".join(request.unfinished_prior_titles)
            if request.unfinished_prior_titles
            else "None"
        )
        prompt = (
            f"Proactive Trigger: {request.event_type} (Priority: {request.priority})\n"
            f"Reason: {request.reason}\n"
            f"Focus Task: {request.focus_task_title or 'None'}\n"
            f"Unfinished From Previous Days: {prior_block}\n\n"
            f"{context_block}\n\n"
            "Compose L.U.N.A.'s proactive spoken message now."
        )

        config = types.GenerateContentConfig(
            system_instruction=proactive_instruction,
            temperature=0.45,
            max_output_tokens=220,
        )

        models_to_try = [self._settings.gemini_model]
        if (
            self._settings.gemini_fallback_model
            and self._settings.gemini_fallback_model != self._settings.gemini_model
        ):
            models_to_try.append(self._settings.gemini_fallback_model)

        last_error: LunaAppError | None = None
        for candidate_model in models_to_try:
            try:
                response = await asyncio.wait_for(
                    client.aio.models.generate_content(
                        model=candidate_model,
                        contents=prompt,
                        config=config,
                    ),
                    timeout=min(self._settings.gemini_timeout_seconds, 12.0),
                )
                text = (getattr(response, "text", None) or "").strip()
                if not text:
                    raise CognitiveInvalidResponseError("Gemini returned an empty proactive text.")
                return ProactiveComposeResponse(
                    event_type=request.event_type,
                    message=text,
                    model=candidate_model,
                    used_ai=True,
                )
            except asyncio.TimeoutError:
                last_error = CognitiveTimeoutError(min(self._settings.gemini_timeout_seconds, 12.0))
            except genai_errors.APIError as exc:
                last_error = _classify_gemini_error(exc, candidate_model)
                if isinstance(last_error, CognitiveAuthError):
                    raise last_error from exc

        if last_error is not None:
            raise last_error
        raise CognitiveModelUnavailableError(self._settings.gemini_model)
