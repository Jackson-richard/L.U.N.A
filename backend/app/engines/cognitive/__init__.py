"""Cognitive Engine placeholder package (Phase 2+: Gemini API reasoning & planning)."""

from app.engines import EngineDescriptor

DESCRIPTOR = EngineDescriptor(
    id="cognitive",
    name="Cognitive Engine",
    status="phase1_placeholder",
    planned_technologies=("Gemini API", "FastAPI"),
    description="Handles contextual reasoning, intent understanding, and companion dialogue.",
)
