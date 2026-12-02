"""Workflow Engine placeholder package (Phase 2+: multi-step routine automation)."""

from app.engines import EngineDescriptor

DESCRIPTOR = EngineDescriptor(
    id="workflow",
    name="Workflow Engine",
    status="phase1_placeholder",
    planned_technologies=("FastAPI", "Gemini Function Calling"),
    description="Executes multi-step daily routines and conditional personal workflows.",
)
