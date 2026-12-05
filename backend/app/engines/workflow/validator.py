"""Strict schema, security, DAG cycle, depth, and approval validation."""

from __future__ import annotations

import re
from collections import defaultdict, deque

from app.core.errors import WorkflowSecurityError, WorkflowValidationError
from app.engines.memory.privacy import MemoryPrivacyManager
from app.engines.workflow.models import (
    ALL_WORKFLOW_ACTIONS,
    ValidatedWorkflowPlan,
    WorkflowActionType,
    WorkflowDependencyEdge,
    WorkflowPlanDraft,
    WorkflowStepDraft,
    compute_plan_version_hash,
)

_PRIVACY = MemoryPrivacyManager()

_DISALLOWED_CODE_PATTERNS: tuple[re.Pattern[str], ...] = (
    re.compile(r"(?i)\b(?:eval|exec|subprocess|os\.system|rm\s+-rf|powershell|cmd\.exe)\b"),
    re.compile(r"(?i)\b(?:drop\s+table|union\s+select|sqlite_master)\b"),
)

_ACTION_SET = set(ALL_WORKFLOW_ACTIONS)


class DependencyResolver:
    """Computes topological layers and rejects cycles or excessive DAG depth."""

    @staticmethod
    def resolve(
        steps: list[WorkflowStepDraft], *, max_depth: int = 5
    ) -> tuple[list[WorkflowDependencyEdge], list[list[str]], int]:
        step_map = {s.step_key: s for s in steps}
        if len(step_map) != len(steps):
            raise WorkflowValidationError("Duplicate step_key values found in workflow plan.")

        edges: list[WorkflowDependencyEdge] = []
        adj: dict[str, list[str]] = defaultdict(list)
        indegree: dict[str, int] = {s.step_key: 0 for s in steps}

        for step in steps:
            deps = list(dict.fromkeys(step.depends_on))
            if step.condition_if_step_succeeded and step.condition_if_step_succeeded not in deps:
                deps.append(step.condition_if_step_succeeded)
            for dep in deps:
                if dep == step.step_key:
                    raise WorkflowValidationError(
                        f"Step '{step.step_key}' cannot depend on itself."
                    )
                if dep not in step_map:
                    raise WorkflowValidationError(
                        f"Step '{step.step_key}' references unknown dependency '{dep}'."
                    )
                edges.append(
                    WorkflowDependencyEdge(step_key=step.step_key, depends_on_step_key=dep)
                )
                adj[dep].append(step.step_key)
                indegree[step.step_key] += 1

        # Kahn's topological layering to detect cycles and compute longest path depth
        queue: deque[str] = deque([k for k, deg in indegree.items() if deg == 0])
        layers: list[list[str]] = []
        visited = 0

        while queue:
            layer_size = len(queue)
            current_layer: list[str] = []
            for _ in range(layer_size):
                node = queue.popleft()
                current_layer.append(node)
                visited += 1
                for nxt in adj[node]:
                    indegree[nxt] -= 1
                    if indegree[nxt] == 0:
                        queue.append(nxt)
            layers.append(current_layer)

        if visited != len(steps):
            raise WorkflowValidationError(
                "Circular dependency detected in workflow plan; cyclic graphs are rejected."
            )

        depth = len(layers)
        if depth > max_depth:
            raise WorkflowValidationError(
                f"Workflow dependency depth ({depth}) exceeds maximum allowed depth ({max_depth})."
            )

        return edges, layers, depth


class WorkflowValidator:
    """Validates AI-generated or user-edited workflow plans against safety & schema rules."""

    def __init__(self, *, max_steps: int = 20, max_depth: int = 5) -> None:
        self.max_steps = max_steps
        self.max_depth = max_depth

    def _validate_step_safety_and_inputs(self, step: WorkflowStepDraft) -> None:
        if step.action_type not in _ACTION_SET:
            raise WorkflowSecurityError(
                f"Action '{step.action_type}' is not in the registered ActionRegistry.",
                reason="unregistered_action",
            )

        blob = f"{step.title}\n{step.description}\n{step.inputs}"
        for pattern in _DISALLOWED_CODE_PATTERNS:
            if pattern.search(blob):
                raise WorkflowSecurityError(
                    "Arbitrary code execution or shell commands are forbidden in workflows.",
                    reason="disallowed_execution_pattern",
                )

        if _PRIVACY.inspect_text(blob, require_sensitive_confirmation=False).is_credential:
            raise WorkflowSecurityError(
                "Credentials, passwords, or API keys cannot be embedded in workflow steps.",
                reason="credential_detected",
            )

        self._validate_action_inputs(step.action_type, step.inputs, step.step_key)

    @staticmethod
    def _validate_action_inputs(
        action: WorkflowActionType, inputs: dict[str, object], step_key: str
    ) -> None:
        if action == "CREATE_TASK":
            title = str(inputs.get("title") or "").strip()
            if not title:
                raise WorkflowValidationError(
                    f"CREATE_TASK step '{step_key}' requires a non-empty 'title'."
                )
        elif action == "CREATE_SUBTASK":
            if not str(inputs.get("title") or "").strip():
                raise WorkflowValidationError(
                    f"CREATE_SUBTASK step '{step_key}' requires 'title'."
                )
            if not (
                inputs.get("task_id")
                or inputs.get("task_title")
                or inputs.get("from_step_key")
            ):
                raise WorkflowValidationError(
                    f"CREATE_SUBTASK step '{step_key}' requires 'task_id', 'task_title', "
                    "or 'from_step_key'."
                )
        elif action in {"UPDATE_TASK", "COMPLETE_TASK", "CANCEL_REMINDER"}:
            if not (
                inputs.get("task_id")
                or inputs.get("task_title")
                or inputs.get("from_step_key")
            ):
                raise WorkflowValidationError(
                    f"{action} step '{step_key}' requires 'task_id', 'task_title', "
                    "or 'from_step_key'."
                )
        elif action == "SCHEDULE_REMINDER":
            if not str(inputs.get("reminder_at") or "").strip():
                raise WorkflowValidationError(
                    f"SCHEDULE_REMINDER step '{step_key}' requires 'reminder_at'."
                )
        elif action == "RESCHEDULE_TASK":
            if not str(inputs.get("new_deadline") or "").strip():
                raise WorkflowValidationError(
                    f"RESCHEDULE_TASK step '{step_key}' requires 'new_deadline'."
                )
        elif action == "RETRIEVE_MEMORY":
            if not str(inputs.get("query") or "").strip():
                raise WorkflowValidationError(
                    f"RETRIEVE_MEMORY step '{step_key}' requires 'query'."
                )
        elif action in {"SPEAK_MESSAGE", "SEND_LOCAL_NOTIFICATION"}:
            if not str(inputs.get("message") or "").strip():
                raise WorkflowValidationError(
                    f"{action} step '{step_key}' requires 'message'."
                )
        elif action == "WAIT_UNTIL":
            if not (inputs.get("until_iso") or inputs.get("delay_minutes")):
                raise WorkflowValidationError(
                    f"WAIT_UNTIL step '{step_key}' requires 'until_iso' or 'delay_minutes'."
                )

    @staticmethod
    def evaluate_approval_policy(plan: WorkflowPlanDraft) -> tuple[bool, list[str], str]:
        reasons: list[str] = []
        create_count = sum(1 for s in plan.steps if s.action_type == "CREATE_TASK")
        modify_count = sum(
            1
            for s in plan.steps
            if s.action_type in {"UPDATE_TASK", "COMPLETE_TASK", "RESCHEDULE_TASK"}
        )
        reschedule_count = sum(1 for s in plan.steps if s.action_type == "RESCHEDULE_TASK")

        if create_count >= 2:
            reasons.append(f"Bulk task creation ({create_count} tasks)")
        if modify_count >= 2:
            reasons.append(f"Bulk task modification ({modify_count} modifications)")
        if reschedule_count >= 2:
            reasons.append(f"Rescheduling {reschedule_count} existing commitments")
        if plan.category in {"personal_routine", "habit_tracking"} and len(plan.steps) >= 3:
            reasons.append("Changing or establishing a multi-step personal routine")
        if any(s.action_type == "REQUEST_USER_APPROVAL" for s in plan.steps):
            reasons.append("Explicit user approval step included in plan")
        for s in plan.steps:
            check = _PRIVACY.inspect_text(
                f"{s.title} {s.inputs}", require_sensitive_confirmation=True
            )
            if check.requires_confirmation:
                reasons.append(f"Sensitive personal topic in step '{s.title}'")
                break

        requires = len(reasons) > 0
        actions_summary = ", ".join(
            f"{s.title} ({s.action_type})" for s in plan.steps[:5]
        )
        suffix = f" (+{len(plan.steps) - 5} more)" if len(plan.steps) > 5 else ""
        preview = f"{plan.title}: {len(plan.steps)} step(s) — {actions_summary}{suffix}."
        return requires, reasons, preview

    def validate(self, plan: WorkflowPlanDraft) -> ValidatedWorkflowPlan:
        if len(plan.steps) > self.max_steps:
            raise WorkflowValidationError(
                f"Workflow contains {len(plan.steps)} steps; maximum allowed is {self.max_steps}."
            )

        for step in plan.steps:
            self._validate_step_safety_and_inputs(step)

        edges, layers, depth = DependencyResolver.resolve(plan.steps, max_depth=self.max_depth)
        requires_approval, reasons, preview = self.evaluate_approval_policy(plan)
        version_hash = compute_plan_version_hash(plan)

        return ValidatedWorkflowPlan(
            **plan.model_dump(),
            dependencies=edges,
            execution_layers=layers,
            dag_depth=depth,
            requires_approval=requires_approval,
            approval_reasons=reasons,
            preview_summary=preview,
            plan_version_hash=version_hash,
        )
