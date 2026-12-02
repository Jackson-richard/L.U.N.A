"""Task Engine placeholder package (Phase 2+: cloud sync with Supabase PostgreSQL)."""

from app.engines import EngineDescriptor

DESCRIPTOR = EngineDescriptor(
    id="task",
    name="Task Engine",
    status="phase1_placeholder",
    planned_technologies=("Supabase PostgreSQL", "SQLite Sync"),
    description="Synchronizes user tasks, priorities, and deadlines across devices.",
)
