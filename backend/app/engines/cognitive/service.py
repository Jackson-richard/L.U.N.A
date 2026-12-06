"""Gemini Cognitive Engine service with async retries, fallback, streaming, and tools."""

from __future__ import annotations

import asyncio
import json
import random
import time
import uuid
from collections.abc import AsyncIterator
from typing import Any

from google import genai
from google.genai import errors as genai_errors
from google.genai import types

from app.api.schemas.cognitive import (
    ChatRequest,
    CognitiveChatResponse,
    CognitiveStatusResponse,
    ConversationMessageInput,
    ToolResultRequest,
    ValidatedToolCall,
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
from app.core.logging import get_logger
from app.engines.cognitive.context_builder import build_context_block
from app.engines.cognitive.personality import build_luna_system_instruction
from app.engines.cognitive.session_store import (
    CognitiveSessionStore,
    PendingCognitiveTurn,
    session_store,
)
from app.engines.cognitive.tools import (
    SUPPORTED_TOOL_NAMES,
    build_gemini_tools,
    validate_tool_call,
)

logger = get_logger("luna.cognitive")


def _extract_status_code(exc: genai_errors.APIError) -> int | None:
    code = getattr(exc, "code", None)
    if isinstance(code, int):
        return code
    return None


def _classify_gemini_error(exc: genai_errors.APIError, model: str) -> LunaAppError:
    status_code = _extract_status_code(exc)
    message_lower = str(exc).lower()

    if status_code in (401, 403) or "api key" in message_lower or "permission" in message_lower:
        return CognitiveAuthError()
    if status_code == 429 or "quota" in message_lower or "resource_exhausted" in message_lower:
        return CognitiveQuotaError()
    if status_code == 404 or "not found" in message_lower or "not supported" in message_lower:
        return CognitiveModelUnavailableError(model=model)
    if status_code in (500, 502, 503, 504):
        return CognitiveModelUnavailableError(model=model)
    return CognitiveInvalidResponseError("Gemini API rejected the request.")


def _build_initial_contents(request: ChatRequest) -> list[types.Content]:
    contents: list[types.Content] = []
    context_text = build_context_block(request.context, request.conversation_summary)
    contents.append(
        types.Content(
            role="user",
            parts=[types.Part.from_text(text=f"[CONTEXT SNAPSHOT]\n{context_text}")],
        )
    )
    contents.append(
        types.Content(
            role="model",
            parts=[types.Part.from_text(text="Understood. I have the current context snapshot.")],
        )
    )

    for turn in request.history[-16:]:
        role = "user" if turn.role == "user" else "model"
        contents.append(types.Content(role=role, parts=[types.Part.from_text(text=turn.text)]))

    contents.append(
        types.Content(role="user", parts=[types.Part.from_text(text=request.message.strip())])
    )
    return contents


def _build_stateless_tool_contents(
    history: list[ConversationMessageInput],
    context_text: str,
    results_payload: list[dict[str, Any]],
) -> list[types.Content]:
    contents: list[types.Content] = [
        types.Content(
            role="user",
            parts=[types.Part.from_text(text=f"[CONTEXT SNAPSHOT]\n{context_text}")],
        ),
        types.Content(
            role="model",
            parts=[types.Part.from_text(text="Understood. I have the current context snapshot.")],
        ),
    ]
    for turn in history[-12:]:
        role = "user" if turn.role == "user" else "model"
        contents.append(types.Content(role=role, parts=[types.Part.from_text(text=turn.text)]))

    summary_json = json.dumps(results_payload, default=str)
    contents.append(
        types.Content(
            role="user",
            parts=[
                types.Part.from_text(
                    text=(
                        "[CLIENT TOOL EXECUTION RESULTS]\n"
                        f"{summary_json}\n"
                        "Summarize only what actually succeeded or failed based on these "
                        "exact results."
                    )
                )
            ],
        )
    )
    return contents


class CognitiveEngineService:
    """Manages Gemini API interaction, validation, retries, and tool-call loops."""

    def __init__(
        self,
        settings: Settings,
        store: CognitiveSessionStore | None = None,
        client_factory: Any = None,
    ) -> None:
        self._settings = settings
        self._store = store or session_store
        self._client_factory = client_factory
        self._cached_client: genai.Client | None = None
        self._cached_client_key: str | None = None

    def ensure_configured(self) -> None:
        """Raise CognitiveNotConfiguredError before streaming if API key is missing."""
        if not (self._settings.gemini_api_key or "").strip():
            raise CognitiveNotConfiguredError()

    def _get_client(self) -> genai.Client:
        api_key = (self._settings.gemini_api_key or "").strip()
        if not api_key:
            raise CognitiveNotConfiguredError()
        if self._client_factory is not None:
            return self._client_factory(api_key)
        if self._cached_client is None or self._cached_client_key != api_key:
            self._cached_client = genai.Client(api_key=api_key)
            self._cached_client_key = api_key
        return self._cached_client

    def get_status(self) -> CognitiveStatusResponse:
        configured = bool((self._settings.gemini_api_key or "").strip())
        return CognitiveStatusResponse(
            status="ready" if configured else "unconfigured",
            configured=configured,
            model=self._settings.gemini_model,
            fallback_model=self._settings.gemini_fallback_model,
            capabilities=[
                "function_calling",
                "streaming",
                "english",
                "tamil_tanglish",
                "client_tool_bridge",
            ],
            tools=list(SUPPORTED_TOOL_NAMES),
        )

    def _build_config(self, language_preference: Any) -> types.GenerateContentConfig:
        return types.GenerateContentConfig(
            system_instruction=build_luna_system_instruction(language_preference),
            tools=build_gemini_tools(),
            temperature=0.4,
            max_output_tokens=1024,
        )

    async def _generate_with_resilience(
        self,
        client: genai.Client,
        contents: list[Any],
        config: types.GenerateContentConfig,
    ) -> tuple[Any, str]:
        models_to_try = [self._settings.gemini_model]
        if (
            self._settings.gemini_fallback_model
            and self._settings.gemini_fallback_model != self._settings.gemini_model
        ):
            models_to_try.append(self._settings.gemini_fallback_model)

        last_error: LunaAppError | None = None
        for model_name in models_to_try:
            for attempt in range(self._settings.gemini_max_retries + 1):
                started = time.perf_counter()
                try:
                    response = await asyncio.wait_for(
                        client.aio.models.generate_content(
                            model=model_name,
                            contents=contents,
                            config=config,
                        ),
                        timeout=self._settings.gemini_timeout_seconds,
                    )
                    latency_ms = round((time.perf_counter() - started) * 1000, 2)
                    usage = getattr(response, "usage_metadata", None)
                    logger.info(
                        "Gemini generation completed",
                        extra={
                            "model": model_name,
                            "latency_ms": latency_ms,
                            "prompt_tokens": getattr(usage, "prompt_token_count", None),
                            "output_tokens": getattr(usage, "candidates_token_count", None),
                            "total_tokens": getattr(usage, "total_token_count", None),
                        },
                    )
                    return response, model_name
                except asyncio.TimeoutError:
                    last_error = CognitiveTimeoutError(self._settings.gemini_timeout_seconds)
                    if attempt < self._settings.gemini_max_retries:
                        jitter = random.uniform(0.05, 0.25)
                        await asyncio.sleep(0.4 * (2**attempt) + jitter)
                        continue
                    break  # Try fallback model on persistent primary timeout
                except genai_errors.APIError as exc:
                    classified = _classify_gemini_error(exc, model_name)
                    last_error = classified
                    if isinstance(classified, CognitiveAuthError):
                        raise classified from exc
                    if isinstance(classified, CognitiveModelUnavailableError):
                        break  # Try fallback model
                    if isinstance(classified, CognitiveQuotaError):
                        if attempt < self._settings.gemini_max_retries:
                            jitter = random.uniform(0.05, 0.3)
                            await asyncio.sleep(0.6 * (2**attempt) + jitter)
                            continue
                        break  # Try fallback model if quota hit on primary
                    raise classified from exc

        if last_error is not None:
            raise last_error
        raise CognitiveModelUnavailableError(self._settings.gemini_model)

    def _parse_gemini_response(
        self,
        response: Any,
        *,
        conversation_id: str,
        turn_id: str,
        model_used: str,
        context: Any,
        prior_contents: list[Any],
    ) -> CognitiveChatResponse:
        candidates = getattr(response, "candidates", None) or []
        if not candidates:
            raise CognitiveInvalidResponseError("Gemini returned no response candidates.")

        first = candidates[0]
        content = getattr(first, "content", None)
        finish_reason = str(getattr(first, "finish_reason", "") or "")
        function_calls = getattr(response, "function_calls", None) or []

        if not function_calls and content and getattr(content, "parts", None):
            extracted = []
            for part in content.parts:
                fc = getattr(part, "function_call", None)
                if fc is not None:
                    extracted.append(fc)
            function_calls = extracted

        if function_calls:
            validated_calls: list[ValidatedToolCall] = []
            for fc in function_calls:
                name = getattr(fc, "name", None)
                if not name:
                    raise CognitiveInvalidResponseError(
                        "Model returned a tool call without a name."
                    )
                args = dict(getattr(fc, "args", None) or {})
                validated_calls.append(validate_tool_call(name, args, context))

            updated_contents = list(prior_contents)
            if content is not None:
                updated_contents.append(content)

            self._store.save_turn(
                PendingCognitiveTurn(
                    turn_id=turn_id,
                    conversation_id=conversation_id,
                    model=model_used,
                    contents=updated_contents,
                    pending_action_ids={call.action_id for call in validated_calls},
                )
            )

            return CognitiveChatResponse(
                conversation_id=conversation_id,
                turn_id=turn_id,
                status="tool_calls_required",
                reply="",
                tool_calls=validated_calls,
                model=model_used,
                finish_reason=finish_reason or "TOOL_CALL",
            )

        text_reply = (getattr(response, "text", None) or "").strip()
        if not text_reply and content and getattr(content, "parts", None):
            text_parts = [
                getattr(p, "text", "") for p in content.parts if getattr(p, "text", None)
            ]
            text_reply = "\n".join(text_parts).strip()

        if not text_reply:
            raise CognitiveInvalidResponseError("Gemini returned an empty response.")

        return CognitiveChatResponse(
            conversation_id=conversation_id,
            turn_id=turn_id,
            status="completed",
            reply=text_reply,
            tool_calls=[],
            model=model_used,
            finish_reason=finish_reason or "STOP",
        )

    async def chat(self, request: ChatRequest) -> CognitiveChatResponse:
        """Process a user chat turn through Gemini with function-calling support."""
        client = self._get_client()
        turn_id = f"turn-{uuid.uuid4().hex[:16]}"
        contents = _build_initial_contents(request)
        config = self._build_config(request.language_preference)

        logger.info(
            "Cognitive chat request started",
            extra={
                "conversation_id": request.conversation_id,
                "turn_id": turn_id,
                "history_len": len(request.history),
            },
        )

        response, model_used = await self._generate_with_resilience(client, contents, config)
        parsed = self._parse_gemini_response(
            response,
            conversation_id=request.conversation_id,
            turn_id=turn_id,
            model_used=model_used,
            context=request.context,
            prior_contents=contents,
        )

        logger.info(
            "Cognitive chat turn finished",
            extra={
                "conversation_id": request.conversation_id,
                "turn_id": turn_id,
                "model": model_used,
                "status": parsed.status,
                "tool_count": len(parsed.tool_calls),
            },
        )
        return parsed

    async def stream_chat(self, request: ChatRequest) -> AsyncIterator[str]:
        """Stream SSE events for chat text chunks or tool-call handoffs."""
        try:
            client = self._get_client()
        except LunaAppError as exc:
            err_payload = json.dumps({"type": "error", "code": exc.code, "message": exc.message})
            yield f"data: {err_payload}\n\n"
            return

        turn_id = f"turn-{uuid.uuid4().hex[:16]}"
        contents = _build_initial_contents(request)
        config = self._build_config(request.language_preference)
        models_to_try = [self._settings.gemini_model]
        if (
            self._settings.gemini_fallback_model
            and self._settings.gemini_fallback_model != self._settings.gemini_model
        ):
            models_to_try.append(self._settings.gemini_fallback_model)

        try:
            stream = None
            model_name = models_to_try[0]
            last_error: LunaAppError | None = None
            for candidate_model in models_to_try:
                model_name = candidate_model
                try:
                    stream = await asyncio.wait_for(
                        client.aio.models.generate_content_stream(
                            model=candidate_model,
                            contents=contents,
                            config=config,
                        ),
                        timeout=self._settings.gemini_timeout_seconds,
                    )
                    break
                except asyncio.TimeoutError:
                    last_error = CognitiveTimeoutError(self._settings.gemini_timeout_seconds)
                except genai_errors.APIError as exc:
                    classified = _classify_gemini_error(exc, candidate_model)
                    last_error = classified
                    if isinstance(classified, CognitiveAuthError):
                        raise classified from exc
                    if not isinstance(
                        classified, (CognitiveModelUnavailableError, CognitiveQuotaError)
                    ):
                        raise classified from exc

            if stream is None:
                if last_error is not None:
                    raise last_error
                raise CognitiveModelUnavailableError(model_name)

            collected_text: list[str] = []
            collected_calls: list[Any] = []
            model_parts: list[Any] = []

            stream_iter = stream.__aiter__()
            while True:
                try:
                    chunk = await asyncio.wait_for(
                        stream_iter.__anext__(),
                        timeout=self._settings.gemini_timeout_seconds,
                    )
                except StopAsyncIteration:
                    break
                chunk_calls = getattr(chunk, "function_calls", None) or []
                if chunk_calls:
                    collected_calls.extend(chunk_calls)
                candidates = getattr(chunk, "candidates", None) or []
                if candidates and getattr(candidates[0], "content", None):
                    parts = getattr(candidates[0].content, "parts", None) or []
                    model_parts.extend(parts)
                chunk_text = getattr(chunk, "text", None)
                if chunk_text:
                    collected_text.append(chunk_text)
                    payload = json.dumps({"type": "chunk", "text": chunk_text})
                    yield f"data: {payload}\n\n"

            if collected_calls:
                validated_calls = [
                    validate_tool_call(
                        getattr(fc, "name", ""),
                        dict(getattr(fc, "args", None) or {}),
                        request.context,
                    )
                    for fc in collected_calls
                ]
                updated_contents = list(contents)
                if model_parts:
                    updated_contents.append(types.Content(role="model", parts=model_parts))
                self._store.save_turn(
                    PendingCognitiveTurn(
                        turn_id=turn_id,
                        conversation_id=request.conversation_id,
                        model=model_name,
                        contents=updated_contents,
                        pending_action_ids={call.action_id for call in validated_calls},
                    )
                )
                done_obj = CognitiveChatResponse(
                    conversation_id=request.conversation_id,
                    turn_id=turn_id,
                    status="tool_calls_required",
                    reply="",
                    tool_calls=validated_calls,
                    model=model_name,
                    finish_reason="TOOL_CALL",
                )
                yield f"data: {json.dumps({'type': 'done', 'response': done_obj.model_dump()})}\n\n"
                return

            full_reply = "".join(collected_text).strip()
            if not full_reply:
                raise CognitiveInvalidResponseError("Gemini stream produced no text.")

            done_obj = CognitiveChatResponse(
                conversation_id=request.conversation_id,
                turn_id=turn_id,
                status="completed",
                reply=full_reply,
                tool_calls=[],
                model=model_name,
                finish_reason="STOP",
            )
            yield f"data: {json.dumps({'type': 'done', 'response': done_obj.model_dump()})}\n\n"
        except asyncio.TimeoutError:
            err_payload = json.dumps(
                {"type": "error", "code": "GEMINI_TIMEOUT", "message": "Stream timed out."}
            )
            yield f"data: {err_payload}\n\n"
        except genai_errors.APIError as exc:
            classified = _classify_gemini_error(exc, model_name)
            err_payload = json.dumps(
                {"type": "error", "code": classified.code, "message": classified.message}
            )
            yield f"data: {err_payload}\n\n"
        except LunaAppError as exc:
            err_payload = json.dumps(
                {"type": "error", "code": exc.code, "message": exc.message}
            )
            yield f"data: {err_payload}\n\n"
        except Exception as exc:
            logger.warning("Unexpected cognitive stream error", extra={"error": type(exc).__name__})
            err_payload = json.dumps(
                {
                    "type": "error",
                    "code": "GEMINI_STREAM_ERROR",
                    "message": "Response stream was interrupted unexpectedly.",
                }
            )
            yield f"data: {err_payload}\n\n"

    async def submit_tool_results(self, request: ToolResultRequest) -> CognitiveChatResponse:
        """Complete a pending function-calling turn using real mobile Task Engine results."""
        for result in request.results:
            if self._store.is_action_executed(result.action_id):
                raise LunaAppError(
                    f"Duplicate tool execution rejected for action_id '{result.action_id}'.",
                    code="DUPLICATE_ACTION_ID",
                    status_code=409,
                    details={"action_id": result.action_id},
                )

        client = self._get_client()
        config = self._build_config(request.language_preference)
        pending_turn = self._store.get_turn(request.turn_id)

        if pending_turn is not None:
            if pending_turn.conversation_id != request.conversation_id:
                raise LunaAppError(
                    "Tool execution result conversation mismatch.",
                    code="CONVERSATION_MISMATCH",
                    status_code=409,
                )
            response_parts = [
                types.Part.from_function_response(
                    name=item.tool_name,
                    response={
                        "success": item.success,
                        "data": item.data,
                        "error": item.error,
                        "user_confirmed": item.user_confirmed,
                    },
                )
                for item in request.results
            ]
            contents = list(pending_turn.contents) + [
                types.Content(role="user", parts=response_parts)
            ]
        else:
            context_text = build_context_block(request.context, request.conversation_summary)
            contents = _build_stateless_tool_contents(
                request.history,
                context_text,
                [r.model_dump() for r in request.results],
            )

        next_turn_id = f"turn-{uuid.uuid4().hex[:16]}"
        response, model_used = await self._generate_with_resilience(client, contents, config)
        parsed = self._parse_gemini_response(
            response,
            conversation_id=request.conversation_id,
            turn_id=next_turn_id,
            model_used=model_used,
            context=request.context,
            prior_contents=contents,
        )
        self._store.mark_actions_executed([r.action_id for r in request.results])
        self._store.remove_turn(request.turn_id)
        return parsed
