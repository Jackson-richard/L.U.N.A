"""Pydantic response schemas for API v1."""

from pydantic import BaseModel


class HealthResponse(BaseModel):
    """Health check response payload."""

    status: str
    service: str
    version: str
    environment: str
    phase: int
    timestamp: str


class EngineStatusItem(BaseModel):
    """Status summary for a single modular L.U.N.A. engine."""

    id: str
    name: str
    status: str
    planned_technologies: list[str]
    description: str


class EnginesStatusResponse(BaseModel):
    """Manifest of all modular L.U.N.A. engines."""

    phase: int
    engines: list[EngineStatusItem]
