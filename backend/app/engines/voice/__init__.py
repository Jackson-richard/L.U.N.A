"""Voice Engine package (Phase 4: Fish Audio TTS synthesis & streaming)."""

from app.engines import EngineDescriptor

DESCRIPTOR = EngineDescriptor(
    id="voice",
    name="Voice Engine",
    status="active",
    planned_technologies=("Fish Audio API", "FastAPI", "WebSockets"),
    description="Synthesizes custom-voice L.U.N.A. speech via Fish Audio REST and WebSocket TTS.",
)
