"""Proactive Engine package (Phase 5: context-aware proactive check-ins & briefings)."""

from app.engines import EngineDescriptor

DESCRIPTOR = EngineDescriptor(
    id="proactive",
    name="Proactive Engine",
    status="active",
    planned_technologies=("Gemini API", "Android Local Notifications", "SQLite Event Bus"),
    description=(
        "Evaluates local task/time context to compose briefings, evening reviews, "
        "deadline alerts, and intelligent follow-ups."
    ),
)
