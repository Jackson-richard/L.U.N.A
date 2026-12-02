"""Modular AI and system engine packages for L.U.N.A. backend.

In Phase 1, each engine directory establishes its typed boundary and reports
its unimplemented status until future phases activate cloud AI, pgvector memory,
and orchestration services.
"""

from dataclasses import dataclass
from typing import Literal


@dataclass(frozen=True)
class EngineDescriptor:
    """Describes the Phase 1 registration state of a backend engine module."""

    id: str
    name: str
    status: Literal["planned", "phase1_placeholder", "active"]
    planned_technologies: tuple[str, ...]
    description: str
