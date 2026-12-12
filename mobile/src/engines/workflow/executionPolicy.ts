import type { WorkflowDomainCategory, WorkflowRecord, WorkflowStepRecord } from '@/core/types';
import { inspectMemoryPrivacy, DEFAULT_MEMORY_PRIVACY_PREFERENCES } from '@/engines/memory/privacyClient';

export const WORKFLOW_LIMITS = {
  maxSteps: 20,
  maxDepth: 5,
  maxConcurrentParallelSteps: 3,
} as const;

export interface PolicyEvaluation {
  requiresApproval: boolean;
  reasons: string[];
  previewSummary: string;
}

const DISALLOWED_EXEC_RE =
  /\b(?:eval|exec|subprocess|os\.system|rm\s+-rf|powershell|cmd\.exe|drop\s+table)\b/i;

export class ExecutionPolicy {
  static evaluateApproval(params: {
    title: string;
    category: WorkflowDomainCategory;
    steps: Pick<WorkflowStepRecord, 'actionType' | 'title' | 'inputJson'>[];
  }): PolicyEvaluation {
    const reasons: string[] = [];
    const createCount = params.steps.filter((s) => s.actionType === 'CREATE_TASK').length;
    const modifyCount = params.steps.filter((s) =>
      ['UPDATE_TASK', 'COMPLETE_TASK', 'RESCHEDULE_TASK'].includes(s.actionType),
    ).length;
    const rescheduleCount = params.steps.filter((s) => s.actionType === 'RESCHEDULE_TASK').length;

    if (createCount >= 2) {
      reasons.push(`Bulk task creation (${createCount} tasks)`);
    }
    if (modifyCount >= 2) {
      reasons.push(`Bulk task modification (${modifyCount} tasks)`);
    }
    if (rescheduleCount >= 2) {
      reasons.push(`Rescheduling ${rescheduleCount} existing commitments`);
    }
    if (
      (params.category === 'personal_routine' || params.category === 'habit_tracking') &&
      params.steps.length >= 3
    ) {
      reasons.push('Modifying or establishing an ongoing routine');
    }
    if (params.steps.some((s) => s.actionType === 'REQUEST_USER_APPROVAL')) {
      reasons.push('Explicit approval checkpoint included');
    }

    for (const s of params.steps) {
      const check = inspectMemoryPrivacy(
        `${s.title} ${JSON.stringify(s.inputJson)}`,
        DEFAULT_MEMORY_PRIVACY_PREFERENCES,
        false,
      );
      if (check.requiresConfirmation) {
        reasons.push(`Sensitive topic in step "${s.title}"`);
        break;
      }
    }

    const previewSteps = params.steps
      .slice(0, 5)
      .map((s) => `${s.title} (${s.actionType})`)
      .join(', ');
    const more = params.steps.length > 5 ? ` (+${params.steps.length - 5} more)` : '';
    return {
      requiresApproval: reasons.length > 0,
      reasons,
      previewSummary: `${params.title}: ${params.steps.length} step(s) — ${previewSteps}${more}.`,
    };
  }

  static assertSafeStep(step: Pick<WorkflowStepRecord, 'title' | 'description' | 'inputJson'>): void {
    const blob = `${step.title}\n${step.description}\n${JSON.stringify(step.inputJson)}`;
    if (DISALLOWED_EXEC_RE.test(blob)) {
      throw new Error('Workflow rejected: arbitrary code or shell commands are forbidden.');
    }
    const check = inspectMemoryPrivacy(blob, DEFAULT_MEMORY_PRIVACY_PREFERENCES, false);
    if (check.isCredential) {
      throw new Error('Workflow rejected: credentials or API keys cannot appear in workflow inputs.');
    }
  }

  static canExecuteWorkflow(wf: WorkflowRecord): { allowed: boolean; reason?: string } {
    if (wf.status === 'CANCELLED' || wf.status === 'COMPLETED') {
      return { allowed: false, reason: `Workflow is already ${wf.status}.` };
    }
    if (wf.requiresApproval && wf.approvedVersionHash !== wf.planVersionHash) {
      return {
        allowed: false,
        reason: 'Explicit user approval for this workflow version is required before execution.',
      };
    }
    return { allowed: true };
  }
}
