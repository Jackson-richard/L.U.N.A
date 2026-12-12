import type { WorkflowDependencyRecord, WorkflowStepRecord } from '@/core/types';

export interface DependencyCheckResult {
  valid: boolean;
  depth: number;
  layers: string[][];
  error?: string;
}

export class DependencyResolver {
  static validateDag(
    steps: Pick<WorkflowStepRecord, 'id' | 'stepKey' | 'conditionIfStepSucceeded'>[],
    deps: Pick<WorkflowDependencyRecord, 'stepId' | 'dependsOnStepId'>[],
    maxDepth: number = 5,
  ): DependencyCheckResult {
    const idSet = new Set(steps.map((s) => s.id));
    const adj = new Map<string, string[]>();
    const indegree = new Map<string, number>();

    for (const step of steps) {
      adj.set(step.id, []);
      indegree.set(step.id, 0);
    }

    for (const edge of deps) {
      if (edge.stepId === edge.dependsOnStepId) {
        return { valid: false, depth: 0, layers: [], error: 'Self-dependency detected in workflow.' };
      }
      if (!idSet.has(edge.stepId) || !idSet.has(edge.dependsOnStepId)) {
        return { valid: false, depth: 0, layers: [], error: 'Dependency points to missing step.' };
      }
      adj.get(edge.dependsOnStepId)?.push(edge.stepId);
      indegree.set(edge.stepId, (indegree.get(edge.stepId) ?? 0) + 1);
    }

    const queue: string[] = [];
    for (const [id, deg] of indegree.entries()) {
      if (deg === 0) queue.push(id);
    }

    const layers: string[][] = [];
    let visited = 0;

    while (queue.length > 0) {
      const layerSize = queue.length;
      const layer: string[] = [];
      for (let i = 0; i < layerSize; i += 1) {
        const current = queue.shift()!;
        layer.push(current);
        visited += 1;
        for (const nxt of adj.get(current) ?? []) {
          const rem = (indegree.get(nxt) ?? 0) - 1;
          indegree.set(nxt, rem);
          if (rem === 0) queue.push(nxt);
        }
      }
      layers.push(layer);
    }

    if (visited !== steps.length) {
      return {
        valid: false,
        depth: 0,
        layers: [],
        error: 'Circular dependency detected in workflow plan.',
      };
    }

    if (layers.length > maxDepth) {
      return {
        valid: false,
        depth: layers.length,
        layers,
        error: `Workflow depth (${layers.length}) exceeds maximum (${maxDepth}).`,
      };
    }

    return { valid: true, depth: layers.length, layers };
  }

  static getRunnableSteps(
    steps: WorkflowStepRecord[],
    deps: WorkflowDependencyRecord[],
  ): { runnable: WorkflowStepRecord[]; skippedByCondition: WorkflowStepRecord[] } {
    const byId = new Map(steps.map((s) => [s.id, s]));
    const byKey = new Map(steps.map((s) => [s.stepKey, s]));
    const depsForStep = new Map<string, WorkflowStepRecord[]>();

    for (const step of steps) {
      depsForStep.set(step.id, []);
    }
    for (const edge of deps) {
      const parent = byId.get(edge.dependsOnStepId);
      if (parent) {
        depsForStep.get(edge.stepId)?.push(parent);
      }
    }

    const runnable: WorkflowStepRecord[] = [];
    const skippedByCondition: WorkflowStepRecord[] = [];

    for (const step of steps) {
      if (step.status !== 'PENDING' && step.status !== 'READY' && step.status !== 'WAITING') {
        continue;
      }
      const parents = depsForStep.get(step.id) ?? [];
      if (step.conditionIfStepSucceeded) {
        const condParent = byKey.get(step.conditionIfStepSucceeded);
        if (condParent && (condParent.status === 'FAILED' || condParent.status === 'SKIPPED')) {
          skippedByCondition.push(step);
          continue;
        }
      }

      const anyFailed = parents.some((p) => p.status === 'FAILED' || p.status === 'CANCELLED');
      if (anyFailed) {
        continue;
      }

      const allSatisfied = parents.every((p) => p.status === 'COMPLETED' || p.status === 'SKIPPED');
      if (allSatisfied) {
        runnable.push(step);
      }
    }

    return { runnable, skippedByCondition };
  }
}
