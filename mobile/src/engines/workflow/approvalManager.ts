import type { WorkflowApprovalRecord, WorkflowRecord } from '@/core/types';
import { computeClientPlanHash } from './workflowValidator';
import type { WorkflowRepository } from './workflowRepository';

export class ApprovalManager {
  constructor(private readonly repo: WorkflowRepository) {}

  async createPendingApproval(wf: WorkflowRecord): Promise<WorkflowApprovalRecord> {
    const now = new Date().toISOString();
    const record: WorkflowApprovalRecord = {
      id: `wfapr-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      workflowId: wf.id,
      userId: wf.userId,
      planVersionHash: wf.planVersionHash,
      decision: 'pending',
      previewSummary: wf.previewSummary,
      reasons: wf.approvalReasons,
      decidedAt: null,
      createdAt: now,
    };
    await this.repo.saveApproval(record);
    return record;
  }

  async decideApproval(
    userId: string,
    workflowId: string,
    decision: 'approve' | 'reject',
  ): Promise<WorkflowRecord | null> {
    const wf = await this.repo.getWorkflowById(userId, workflowId);
    if (!wf) return null;

    const currentHash = computeClientPlanHash(wf);
    const resolvedHash = wf.planVersionHash || currentHash;
    const now = new Date().toISOString();

    if (decision === 'approve') {
      await this.repo.saveApproval({
        id: `wfapr-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        workflowId,
        userId,
        planVersionHash: resolvedHash,
        decision: 'approved',
        previewSummary: wf.previewSummary,
        reasons: wf.approvalReasons,
        decidedAt: now,
        createdAt: now,
      });
      await this.repo.updateWorkflowMeta(userId, workflowId, {
        status: 'READY',
        approvedVersionHash: resolvedHash,
        failureReason: null,
      });
    } else {
      await this.repo.saveApproval({
        id: `wfapr-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        workflowId,
        userId,
        planVersionHash: resolvedHash,
        decision: 'rejected',
        previewSummary: wf.previewSummary,
        reasons: wf.approvalReasons,
        decidedAt: now,
        createdAt: now,
      });
      await this.repo.updateWorkflowMeta(userId, workflowId, {
        status: 'CANCELLED',
        approvedVersionHash: null,
      });
    }

    return this.repo.getWorkflowById(userId, workflowId);
  }

  async invalidateIfModified(userId: string, wf: WorkflowRecord): Promise<WorkflowRecord> {
    const newHash = computeClientPlanHash(wf);
    if (wf.approvedVersionHash && wf.approvedVersionHash !== newHash) {
      const now = new Date().toISOString();
      await this.repo.saveApproval({
        id: `wfapr-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        workflowId: wf.id,
        userId,
        planVersionHash: newHash,
        decision: 'invalidated',
        previewSummary: wf.previewSummary,
        reasons: ['Material plan changes invalidated previous approval'],
        decidedAt: now,
        createdAt: now,
      });
      await this.repo.updateWorkflowMeta(userId, wf.id, {
        planVersionHash: newHash,
        approvedVersionHash: null,
        requiresApproval: true,
        status: 'AWAITING_APPROVAL',
      });
      return (await this.repo.getWorkflowById(userId, wf.id)) ?? wf;
    }
    return wf;
  }
}
