"""Voice Engine placeholder package (Phase 2+: Gemini Live API real-time audio)."""

from app.engines import EngineDescriptor

DESCRIPTOR = EngineDescriptor(
    id="voice",
    name="Voice Engine",
    status="phase1_placeholder",
    planned_technologies=("Gemini Live API", "WebSockets"),
    description="Coordinates real-time bidirectional voice streaming and audio sessions.",
)
