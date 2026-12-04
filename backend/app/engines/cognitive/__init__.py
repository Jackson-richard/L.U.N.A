"""Cognitive Engine package (Phase 3: Gemini API reasoning & function calling)."""

from app.engines import EngineDescriptor

DESCRIPTOR = EngineDescriptor(
    id="cognitive",
    name="Cognitive Engine",
    status="active",
    planned_technologies=("Gemini API", "google-genai", "FastAPI"),
    description="Handles contextual reasoning, personality, and validated client tool calling.",
)
