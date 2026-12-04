"""In-memory turn state and duplicate action prevention store."""

from __future__ import annotations

import time
from dataclasses import dataclass, field
from typing import Any


@dataclass
class PendingCognitiveTurn:
    """Stores pending function calls for a turn awaiting mobile tool execution."""

    turn_id: str
    conversation_id: str
    model: str
    contents: list[Any]
    pending_action_ids: set[str]
    created_at: float = field(default_factory=time.monotonic)


class CognitiveSessionStore:
    """Tracks pending turns and deduplicates executed action_ids."""

    def __init__(self, ttl_seconds: float = 900.0) -> None:
        self._ttl_seconds = ttl_seconds
        self._turns: dict[str, PendingCognitiveTurn] = {}
        self._executed_actions: dict[str, float] = {}

    def _prune(self) -> None:
        cutoff = time.monotonic() - self._ttl_seconds
        expired_turns = [k for k, v in self._turns.items() if v.created_at < cutoff]
        for key in expired_turns:
            del self._turns[key]
        expired_actions = [k for k, ts in self._executed_actions.items() if ts < cutoff]
        for key in expired_actions:
            del self._executed_actions[key]

    def save_turn(self, turn: PendingCognitiveTurn) -> None:
        self._prune()
        self._turns[turn.turn_id] = turn

    def get_turn(self, turn_id: str) -> PendingCognitiveTurn | None:
        self._prune()
        return self._turns.get(turn_id)

    def remove_turn(self, turn_id: str) -> None:
        self._turns.pop(turn_id, None)

    def is_action_executed(self, action_id: str) -> bool:
        self._prune()
        return action_id in self._executed_actions

    def mark_actions_executed(self, action_ids: list[str]) -> None:
        now = time.monotonic()
        for action_id in action_ids:
            self._executed_actions[action_id] = now

    def clear(self) -> None:
        self._turns.clear()
        self._executed_actions.clear()


session_store = CognitiveSessionStore()
