import type { WorkflowRecord } from '@/core/types';
import { ActionRegistry } from './actionRegistry';
import { DependencyResolver } from './dependencyResolver';
import { ExecutionPolicy, WORKFLOW_LIMITS } from './executionPolicy';

export function computeClientPlanHash(wf: Pick<WorkflowRecord, 'title' | 'objective' | 'category' | 'priority' | 'deadline' | 'steps'>): string {
  const canonical = JSON.stringify({
    title: wf.title.trim(),
    objective: wf.objective.trim(),
    category: wf.category,
    priority: wf.priority,
    deadline: wf.deadline,
    steps: wf.steps.map((s) => ({
      stepKey: s.stepKey,
      actionType: s.actionType,
      title: s.title.trim(),
      inputJson: s.inputJson,
      conditionIfStepSucceeded: s.conditionIfStepSucceeded,
    })),
  });
  let hash = 2166136261;
  for (let i = 0; i < canonical.length; i += 1) {
    hash ^= canonical.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return `wfv-${(hash >>> 0).toString(16).padStart(8, '0')}`;
}

export class WorkflowValidator {
  static validateWorkflow(wf: WorkflowRecord): void {
    if (wf.steps.length === 0) {
      throw new Error('Workflow must contain at least one step.');
    }
    if (wf.steps.length > WORKFLOW_LIMITS.maxSteps) {
      throw new Error(
        `Workflow has ${wf.steps.length} steps; maximum allowed is ${WORKFLOW_LIMITS.maxSteps}.`,
      );
    }

    for (const step of wf.steps) {
      if (!ActionRegistry.isRegistered(step.actionType)) {
        throw new Error(`Unregistered action "${step.actionType}" rejected by ActionRegistry.`);
      }
      ExecutionPolicy.assertSafeStep(step);
      ActionRegistry.validateInput(step.actionType, step.inputJson);
    }

    const dag = DependencyResolver.validateDag(wf.steps, wf.dependencies, WORKFLOW_LIMITS.maxDepth);
    if (!dag.valid) {
      throw new Error(dag.error ?? 'Workflow dependency graph validation failed.');
    }
  }
}
