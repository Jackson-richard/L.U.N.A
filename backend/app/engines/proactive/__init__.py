"""Proactive Engine placeholder package (Phase 2+: anticipatory companion triggers)."""

from app.engines import EngineDescriptor

DESCRIPTOR = EngineDescriptor(
    id="proactive",
    name="Proactive Engine",
    status="phase1_placeholder",
    planned_technologies=("Gemini API", "Firebase Cloud Messaging"),
    description="Generates timely proactive check-ins, nudges, and daily briefings.",
)
