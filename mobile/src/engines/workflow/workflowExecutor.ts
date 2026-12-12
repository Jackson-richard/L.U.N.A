import type { WorkflowRecord, WorkflowStepRecord } from '@/core/types';
import {
  ActionRegistry,
  getDefaultActionDependencies,
  type ActionDependencies,
} from './actionRegistry';
import { ApprovalManager } from './approvalManager';
import { DependencyResolver } from './dependencyResolver';
import { ExecutionPolicy, WORKFLOW_LIMITS } from './executionPolicy';
import { ProgressTracker } from './progressTracker';
import type { WorkflowRepository } from './workflowRepository';
import { WorkflowValidator } from './workflowValidator';

function waitMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class WorkflowExecutor {
  private readonly pausedOrCancelled = new Set<string>();

  constructor(
    private readonly repo: WorkflowRepository,
    private readonly approvalManager: ApprovalManager,
    private readonly progressTracker: ProgressTracker,
    private readonly depsProvider: () => ActionDependencies = getDefaultActionDependencies,
    private readonly onStateChange?: () => void,
  ) {}

  signalStop(workflowId: string): void {
    this.pausedOrCancelled.add(workflowId);
  }

  async executeWorkflow(userId: string, workflowId: string): Promise<WorkflowRecord | null> {
    this.pausedOrCancelled.delete(workflowId);
    let wf = await this.repo.getWorkflowById(userId, workflowId);
    if (!wf) return null;

    wf = await this.approvalManager.invalidateIfModified(userId, wf);
    const gate = ExecutionPolicy.canExecuteWorkflow(wf);
    if (!gate.allowed) {
      throw new Error(gate.reason ?? 'Workflow is not authorized for execution.');
    }

    WorkflowValidator.validateWorkflow(wf);

    await this.repo.updateWorkflowMeta(userId, workflowId, {
      status: 'RUNNING',
      startedAt: wf.startedAt ?? new Date().toISOString(),
      failureReason: null,
    });
    this.onStateChange?.();

    const stepOutputs = new Map<string, Record<string, unknown>>();
    for (const s of wf.steps) {
      if (s.status === 'COMPLETED' && s.outputJson) {
        stepOutputs.set(s.stepKey, s.outputJson);
      }
    }

    while (!this.pausedOrCancelled.has(workflowId)) {
      const current = await this.repo.getWorkflowById(userId, workflowId);
      if (!current || current.status === 'PAUSED' || current.status === 'CANCELLED') {
        break;
      }

      const { runnable, skippedByCondition } = DependencyResolver.getRunnableSteps(
        current.steps,
        current.dependencies,
      );

      for (const skip of skippedByCondition) {
        await this.repo.updateStep(userId, { ...skip, status: 'SKIPPED' });
      }

      if (runnable.length === 0) {
        const refreshed = await this.repo.getWorkflowById(userId, workflowId);
        if (!refreshed) break;
        const anyFailed = refreshed.steps.some((s) => s.status === 'FAILED');
        const anyWaiting = refreshed.steps.some((s) => s.status === 'WAITING');
        const allDone = refreshed.steps.every(
          (s) => s.status === 'COMPLETED' || s.status === 'SKIPPED',
        );

        await this.repo.updateWorkflowMeta(userId, workflowId, {
          status: anyFailed
            ? 'FAILED'
            : anyWaiting
              ? 'WAITING'
              : allDone
                ? 'COMPLETED'
                : 'PAUSED',
          progressPercent: ProgressTracker.computePercent(refreshed),
          currentStepId: null,
          completedAt: allDone ? new Date().toISOString() : null,
          failureReason: anyFailed
            ? refreshed.steps.find((s) => s.status === 'FAILED')?.errorMessage ?? 'Step failed.'
            : null,
        });
        break;
      }

      // Execute independent wave steps safely in bounded parallel batches
      const batch = runnable.slice(0, WORKFLOW_LIMITS.maxConcurrentParallelSteps);
      await Promise.all(
        batch.map((step) => this.executeSingleStep(userId, workflowId, step, stepOutputs)),
      );

      await this.progressTracker.syncWorkflowProgress(userId, workflowId);
      this.onStateChange?.();
    }

    this.pausedOrCancelled.delete(workflowId);
    const finalWf = await this.repo.getWorkflowById(userId, workflowId);
    this.onStateChange?.();
    return finalWf;
  }

  async retryStep(
    userId: string,
    workflowId: string,
    stepId: string,
  ): Promise<WorkflowRecord | null> {
    const wf = await this.repo.getWorkflowById(userId, workflowId);
    if (!wf) return null;
    const step = wf.steps.find((s) => s.id === stepId);
    if (!step) return null;

    await this.repo.updateStep(userId, {
      ...step,
      status: 'PENDING',
      retryCount: 0,
      errorMessage: null,
      startedAt: null,
      completedAt: null,
      idempotencyKey: `${workflowId}:${step.stepKey}:retry-${Date.now()}`,
    });
    await this.repo.updateWorkflowMeta(userId, workflowId, {
      status: 'READY',
      failureReason: null,
    });
    return this.executeWorkflow(userId, workflowId);
  }

  private async executeSingleStep(
    userId: string,
    workflowId: string,
    step: WorkflowStepRecord,
    stepOutputs: Map<string, Record<string, unknown>>,
  ): Promise<void> {
    const startedMs = Date.now();

    // Idempotency guard: never re-run an already completed side effect
    const prior = await this.repo.hasSuccessfulExecution(step.idempotencyKey);
    if (prior) {
      stepOutputs.set(step.stepKey, prior.detail);
      await this.repo.updateStep(userId, {
        ...step,
        status: 'COMPLETED',
        outputJson: prior.detail,
        completedAt: prior.createdAt,
      });
      return;
    }

    const descriptor = ActionRegistry.getDescriptor(step.actionType);
    const deps = this.depsProvider();
    let attempt = step.retryCount;
    const maxAttempts = 1 + Math.max(0, Math.min(step.maxRetries, descriptor.retryPolicy.maxRetries));

    while (attempt < maxAttempts) {
      if (this.pausedOrCancelled.has(workflowId)) {
        await this.repo.updateStep(userId, { ...step, status: 'PENDING', retryCount: attempt });
        return;
      }

      attempt += 1;
      await this.repo.updateWorkflowMeta(userId, workflowId, { currentStepId: step.id });
      await this.repo.updateStep(userId, {
        ...step,
        status: 'RUNNING',
        retryCount: attempt - 1,
        startedAt: step.startedAt ?? new Date().toISOString(),
      });

      const timeoutMs = Math.min(step.timeoutMs, descriptor.retryPolicy.timeoutMs);
      let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
      try {
        const output = await Promise.race([
          descriptor.execute({ step, stepOutputsByKey: stepOutputs, userId }, deps),
          new Promise<never>((_, reject) => {
            timeoutHandle = setTimeout(
              () => reject(new Error(`Step timed out after ${timeoutMs}ms`)),
              timeoutMs,
            );
          }),
        ]);

        const durationMs = Date.now() - startedMs;
        if (step.actionType === 'WAIT_UNTIL' && output.waiting === true) {
          await this.repo.updateStep(userId, {
            ...step,
            status: 'WAITING',
            outputJson: output,
            retryCount: attempt - 1,
          });
          await this.repo.appendHistory({
            id: `wfh-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
            workflowId,
            stepId: step.id,
            userId,
            attempt,
            status: 'WAITING',
            idempotencyKey: step.idempotencyKey,
            detail: output,
            durationMs,
            createdAt: new Date().toISOString(),
          });
          return;
        }

        stepOutputs.set(step.stepKey, output);
        await this.repo.updateStep(userId, {
          ...step,
          status: 'COMPLETED',
          outputJson: output,
          retryCount: attempt - 1,
          errorMessage: null,
          completedAt: new Date().toISOString(),
        });
        await this.repo.appendHistory({
          id: `wfh-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          workflowId,
          stepId: step.id,
          userId,
          attempt,
          status: 'COMPLETED',
          idempotencyKey: step.idempotencyKey,
          detail: output,
          durationMs,
          createdAt: new Date().toISOString(),
        });
        return;
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Step execution error.';
        const durationMs = Date.now() - startedMs;
        await this.repo.appendHistory({
          id: `wfh-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          workflowId,
          stepId: step.id,
          userId,
          attempt,
          status: 'FAILED_ATTEMPT',
          idempotencyKey: step.idempotencyKey,
          detail: { error: message },
          durationMs,
          createdAt: new Date().toISOString(),
        });

        if (attempt < maxAttempts) {
          const backoffMs = descriptor.retryPolicy.baseDelayMs * Math.pow(2, attempt - 1);
          await waitMs(Math.min(backoffMs, 2500));
          continue;
        }

        await this.repo.updateStep(userId, {
          ...step,
          status: 'FAILED',
          retryCount: attempt,
          errorMessage: message,
        });
        return;
      } finally {
        if (timeoutHandle !== undefined) {
          clearTimeout(timeoutHandle);
        }
      }
    }

    await this.repo.updateStep(userId, {
      ...step,
      status: 'FAILED',
      retryCount: attempt,
      errorMessage: step.errorMessage ?? 'Step retry limit already exhausted.',
    });
  }
}
