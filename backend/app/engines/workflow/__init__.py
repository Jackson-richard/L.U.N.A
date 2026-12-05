"""Workflow Engine package marker (Phase 7: Active)."""

from app.engines import EngineDescriptor

DESCRIPTOR = EngineDescriptor(
    id="workflow",
    name="Workflow Engine",
    status="active",
    planned_technologies=(
        "FastAPI",
        "Gemini Structured Planning",
        "Dependency DAG Executor",
        "SQLite Persistence",
    ),
    description=(
        "Goal-oriented multi-step workflow planner and deterministic execution engine "
        "with approval gates, dependency resolution, schedules, and recovery."
    ),
)
