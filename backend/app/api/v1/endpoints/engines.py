"""Engine capability manifest endpoints for Phase 1 architecture visibility."""

from fastapi import APIRouter

from app.api.schemas import EnginesStatusResponse, EngineStatusItem
from app.core.errors import EngineNotImplementedError
from app.engines.background import DESCRIPTOR as BACKGROUND_DESCRIPTOR
from app.engines.cognitive import DESCRIPTOR as COGNITIVE_DESCRIPTOR
from app.engines.memory import DESCRIPTOR as MEMORY_DESCRIPTOR
from app.engines.proactive import DESCRIPTOR as PROACTIVE_DESCRIPTOR
from app.engines.task import DESCRIPTOR as TASK_DESCRIPTOR
from app.engines.voice import DESCRIPTOR as VOICE_DESCRIPTOR
from app.engines.workflow import DESCRIPTOR as WORKFLOW_DESCRIPTOR

router = APIRouter(prefix="/engines", tags=["engines"])

_ENGINE_DESCRIPTORS = (
    COGNITIVE_DESCRIPTOR,
    MEMORY_DESCRIPTOR,
    PROACTIVE_DESCRIPTOR,
    VOICE_DESCRIPTOR,
    TASK_DESCRIPTOR,
    WORKFLOW_DESCRIPTOR,
    BACKGROUND_DESCRIPTOR,
)


@router.get(
    "/status",
    response_model=EnginesStatusResponse,
    summary="List modular engine statuses",
)
def list_engine_statuses() -> EnginesStatusResponse:
    """Return Phase 1 readiness status for each of the seven modular engines."""
    return EnginesStatusResponse(
        phase=1,
        engines=[
            EngineStatusItem(
                id=item.id,
                name=item.name,
                status=item.status,
                planned_technologies=list(item.planned_technologies),
                description=item.description,
            )
            for item in _ENGINE_DESCRIPTORS
        ],
    )


@router.post(
    "/{engine_id}/invoke",
    summary="Placeholder invocation endpoint for future engines",
)
def invoke_engine_placeholder(engine_id: str) -> None:
    """Explicitly report 501 Not Implemented for Phase 2+ engines."""
    raise EngineNotImplementedError(engine_name=engine_id, capability="invoke")
