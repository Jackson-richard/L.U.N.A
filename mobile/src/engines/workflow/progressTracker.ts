import type { WorkflowRecord } from '@/core/types';
import type { WorkflowRepository } from './workflowRepository';

export interface WorkflowProgressSummary {
  workflowId: string;
  title: string;
  status: WorkflowRecord['status'];
  totalSteps: number;
  completedSteps: number;
  failedSteps: number;
  pendingSteps: number;
  progressPercent: number;
}

export class ProgressTracker {
  constructor(private readonly repo: WorkflowRepository) {}

  static computePercent(wf: Pick<WorkflowRecord, 'steps'>): number {
    if (wf.steps.length === 0) return 0;
    const finished = wf.steps.filter(
      (s) => s.status === 'COMPLETED' || s.status === 'SKIPPED',
    ).length;
    return Math.round((finished / wf.steps.length) * 100);
  }

  static summarize(wf: WorkflowRecord): WorkflowProgressSummary {
    const completedSteps = wf.steps.filter(
      (s) => s.status === 'COMPLETED' || s.status === 'SKIPPED',
    ).length;
    const failedSteps = wf.steps.filter((s) => s.status === 'FAILED').length;
    const pendingSteps = wf.steps.filter(
      (s) =>
        s.status === 'PENDING' ||
        s.status === 'READY' ||
        s.status === 'RUNNING' ||
        s.status === 'WAITING',
    ).length;
    return {
      workflowId: wf.id,
      title: wf.title,
      status: wf.status,
      totalSteps: wf.steps.length,
      completedSteps,
      failedSteps,
      pendingSteps,
      progressPercent: ProgressTracker.computePercent(wf),
    };
  }

  async syncWorkflowProgress(userId: string, workflowId: string): Promise<WorkflowRecord | null> {
    const wf = await this.repo.getWorkflowById(userId, workflowId);
    if (!wf) return null;
    const percent = ProgressTracker.computePercent(wf);
    await this.repo.updateWorkflowMeta(userId, workflowId, { progressPercent: percent });
    return this.repo.getWorkflowById(userId, workflowId);
  }
}
