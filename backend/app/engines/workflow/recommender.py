"""Non-destructive workflow adjustment recommendations based on real progress."""

from __future__ import annotations

from pydantic import BaseModel, Field

from app.api.schemas.cognitive import ContextSnapshot


class ActiveWorkflowSummaryInput(BaseModel):
    """Compact snapshot of an active client workflow sent for adjustment guidance."""

    workflow_id: str = Field(..., min_length=1, max_length=128)
    title: str = Field(..., min_length=1, max_length=200)
    status: str
    progress_percent: int = Field(default=0, ge=0, le=100)
    deadline: str | None = None
    failed_steps: int = 0
    pending_steps: int = 0


class WorkflowRecommendationItem(BaseModel):
    """Single safe recommendation requiring user consent before altering approved plans."""

    workflow_id: str
    recommendation_type: str  # "retry_failed" | "reschedule_light" | "pause_overload" | "celebrate"
    title: str
    reason: str
    suggested_action: str
    requires_user_approval: bool = True


class WorkflowRecommender:
    """Detects workflow bottlenecks, delays, and completion wins without mutating plans."""

    def analyze(
        self,
        *,
        workflows: list[ActiveWorkflowSummaryInput],
        context: ContextSnapshot,
    ) -> list[WorkflowRecommendationItem]:
        recs: list[WorkflowRecommendationItem] = []
        overdue_count = context.progress.overdue_count

        for wf in workflows[:10]:
            if wf.failed_steps > 0:
                recs.append(
                    WorkflowRecommendationItem(
                        workflow_id=wf.workflow_id,
                        recommendation_type="retry_failed",
                        title=f"Retry failed step in '{wf.title}'",
                        reason=f"{wf.failed_steps} step(s) failed and need retry or review.",
                        suggested_action="Open Workflow Timeline and retry the failed step.",
                        requires_user_approval=False,
                    )
                )
            elif wf.status in {"RUNNING", "READY", "WAITING"} and overdue_count >= 3:
                recs.append(
                    WorkflowRecommendationItem(
                        workflow_id=wf.workflow_id,
                        recommendation_type="pause_overload",
                        title=f"Lighten load for '{wf.title}'",
                        reason=(
                            f"You have {overdue_count} overdue tasks "
                            "competing with this workflow."
                        ),
                        suggested_action=(
                            "Pause or reschedule low-priority steps after your confirmation."
                        ),
                        requires_user_approval=True,
                    )
                )
            elif wf.progress_percent == 100 and wf.status == "COMPLETED":
                recs.append(
                    WorkflowRecommendationItem(
                        workflow_id=wf.workflow_id,
                        recommendation_type="celebrate",
                        title=f"Milestone achieved: '{wf.title}'",
                        reason="All workflow steps completed cleanly.",
                        suggested_action="Capture key takeaways in Memory Vault if helpful.",
                        requires_user_approval=False,
                    )
                )

        return recs
