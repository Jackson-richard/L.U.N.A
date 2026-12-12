import { logger } from '@/core/logger';
import type { WorkflowRepository } from './workflowRepository';

export interface RecoveryReport {
  recoveredWorkflowIds: string[];
  restoredCompletedStepCount: number;
}

export class RecoveryManager {
  constructor(private readonly repo: WorkflowRepository) {}

  /**
   * Reconcile workflows interrupted mid-flight by an app crash/restart.
   * Any step stuck in RUNNING checks execution history by idempotency_key:
   * - If COMPLETED history exists, promote step cleanly to COMPLETED (no duplicate re-run).
   * - Otherwise revert step to PENDING and move interrupted RUNNING workflow to PAUSED.
   */
  async recoverInterruptedWorkflows(userId: string): Promise<RecoveryReport> {
    const runningWorkflows = await this.repo.listWorkflows(userId, 'RUNNING');
    const recoveredIds: string[] = [];
    let restoredSteps = 0;

    for (const wf of runningWorkflows) {
      let touched = false;
      for (const step of wf.steps) {
        if (step.status === 'RUNNING') {
          touched = true;
          const prior = await this.repo.hasSuccessfulExecution(step.idempotencyKey);
          if (prior) {
            await this.repo.updateStep(userId, {
              ...step,
              status: 'COMPLETED',
              outputJson: prior.detail,
              completedAt: prior.createdAt,
            });
            restoredSteps += 1;
          } else {
            await this.repo.updateStep(userId, {
              ...step,
              status: 'PENDING',
              errorMessage: 'Interrupted during restart; ready to resume safely.',
            });
          }
        }
      }

      const fresh = await this.repo.getWorkflowById(userId, wf.id);
      if (fresh) {
        const allDone = fresh.steps.every(
          (s) => s.status === 'COMPLETED' || s.status === 'SKIPPED',
        );
        await this.repo.updateWorkflowMeta(userId, wf.id, {
          status: allDone ? 'COMPLETED' : 'PAUSED',
          currentStepId: null,
          completedAt: allDone ? new Date().toISOString() : null,
          failureReason: allDone
            ? null
            : touched
              ? 'Paused cleanly after app restart recovery.'
              : wf.failureReason,
        });
        recoveredIds.push(wf.id);
      }
    }

    if (recoveredIds.length > 0) {
      logger.info('RecoveryManager', 'Recovered interrupted workflows after restart', {
        recoveredCount: recoveredIds.length,
        restoredSteps,
      });
    }

    return { recoveredWorkflowIds: recoveredIds, restoredCompletedStepCount: restoredSteps };
  }
}
