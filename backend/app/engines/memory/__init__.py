"""Memory Engine placeholder package (Phase 2+: PostgreSQL + pgvector long-term memory)."""

from app.engines import EngineDescriptor

DESCRIPTOR = EngineDescriptor(
    id="memory",
    name="Memory Engine",
    status="phase1_placeholder",
    planned_technologies=("Supabase PostgreSQL", "pgvector"),
    description="Stores and retrieves semantic memories, preferences, goals, and habits.",
)
