"""Memory Engine package marker (Phase 6: Active)."""

from app.engines import EngineDescriptor

DESCRIPTOR = EngineDescriptor(
    id="memory",
    name="Memory Engine",
    status="active",
    planned_technologies=(
        "Supabase PostgreSQL",
        "pgvector",
        "Gemini Embeddings",
        "Supabase Auth",
    ),
    description=(
        "User-isolated long-term semantic memory with pgvector retrieval, "
        "structured Gemini extraction, conflict resolution, and privacy controls."
    ),
)
