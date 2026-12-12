import type {
  EngineModule,
  WorkflowDomainCategory,
  WorkflowExecutionHistoryRecord,
  WorkflowRecord,
  WorkflowScheduleKind,
  WorkflowScheduleRecord,
  WorkflowStatus,
  WorkflowTemplateRecord,
  WorkflowTemplateStepSpec,
  TaskPriority,
} from '@/core/types';
import { authService, type LunaAuthService } from '@/engines/auth/authService';
import { domainEventBus } from '@/engines/events/eventBus';
import { ApprovalManager } from './approvalManager';
import { ExecutionPolicy } from './executionPolicy';
import { ProgressTracker, type WorkflowProgressSummary } from './progressTracker';
import { RecoveryManager } from './recoveryManager';
import { WorkflowExecutor } from './workflowExecutor';
import { WorkflowPlanner, type PlannedWorkflowResult } from './workflowPlanner';
import { WorkflowRepository, workflowRepository } from './workflowRepository';
import { WorkflowScheduler } from './workflowScheduler';
import { WorkflowTemplateManager } from './workflowTemplateManager';

export interface IWorkflowEngine extends EngineModule {
  subscribe(listener: () => void): () => void;
  initialize(): Promise<void>;
  dispose(): void;
  listWorkflows(statusFilter?: WorkflowStatus): Promise<WorkflowRecord[]>;
  getWorkflow(workflowId: string): Promise<WorkflowRecord | null>;
  createWorkflow(params: {
    objective: string;
    preferredCategory?: WorkflowDomainCategory;
    priority?: TaskPriority;
    autoStart?: boolean;
  }): Promise<PlannedWorkflowResult>;
  createWorkflowFromTemplate(
    templateId: string,
    customObjective?: string,
  ): Promise<WorkflowRecord>;
  approveWorkflow(workflowId: string, decision: 'approve' | 'reject'): Promise<WorkflowRecord | null>;
  startWorkflow(workflowId: string): Promise<WorkflowRecord | null>;
  pauseWorkflow(workflowId: string): Promise<WorkflowRecord | null>;
  resumeWorkflow(workflowId: string): Promise<WorkflowRecord | null>;
  cancelWorkflow(workflowId: string): Promise<WorkflowRecord | null>;
  retryStep(workflowId: string, stepId: string): Promise<WorkflowRecord | null>;
  getWorkflowProgress(workflowId: string): Promise<WorkflowProgressSummary | null>;
  getExecutionHistory(workflowId: string): Promise<WorkflowExecutionHistoryRecord[]>;
  listTemplates(): Promise<WorkflowTemplateRecord[]>;
  saveCustomTemplate(params: {
    title: string;
    description: string;
    category: WorkflowDomainCategory;
    steps: WorkflowTemplateStepSpec[];
    existingSlug?: string;
  }): Promise<WorkflowTemplateRecord>;
  deleteCustomTemplate(templateId: string): Promise<boolean>;
  scheduleWorkflow(params: {
    workflowId: string;
    scheduleKind: WorkflowScheduleKind;
    cronOrTime: string;
    nextRunAt?: string | null;
    triggerTaskId?: string | null;
  }): Promise<WorkflowScheduleRecord>;
  listSchedules(): Promise<WorkflowScheduleRecord[]>;
  getProactiveRecommendations(): Promise<
    { workflowId: string; title: string; reason: string; suggestion: string }[]
  >;
}

const GUEST_USER = 'guest';

export class Phase7WorkflowEngine implements IWorkflowEngine {
  readonly id = 'workflow' as const;
  readonly name = 'Workflow Engine';
  readonly readiness = 'active_cloud' as const;
  readonly summary =
    'Goal-oriented DAG workflow engine with Gemini planning, approval gates, SQLite persistence, and schedules.';

  private readonly listeners = new Set<() => void>();
  private readonly approvalManager: ApprovalManager;
  private readonly progressTracker: ProgressTracker;
  private readonly recoveryManager: RecoveryManager;
  private readonly templateManager: WorkflowTemplateManager;
  private readonly planner: WorkflowPlanner;
  private readonly executor: WorkflowExecutor;
  private readonly scheduler: WorkflowScheduler;

  constructor(
    private readonly repo: WorkflowRepository = workflowRepository,
    private readonly auth: LunaAuthService = authService,
    planner?: WorkflowPlanner,
  ) {
    this.approvalManager = new ApprovalManager(this.repo);
    this.progressTracker = new ProgressTracker(this.repo);
    this.recoveryManager = new RecoveryManager(this.repo);
    this.templateManager = new WorkflowTemplateManager(this.repo);
    this.planner = planner ?? new WorkflowPlanner();
    this.executor = new WorkflowExecutor(
      this.repo,
      this.approvalManager,
      this.progressTracker,
      undefined,
      () => this.emitChange(),
    );
    this.scheduler = new WorkflowScheduler(this.repo, async (userId, workflowId) => {
      const wf = await this.repo.getWorkflowById(userId, workflowId);
      if (wf && ExecutionPolicy.canExecuteWorkflow(wf).allowed && wf.status === 'READY') {
        await this.executor.executeWorkflow(userId, workflowId);
      }
      this.emitChange();
    });
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emitChange(): void {
    for (const listener of this.listeners) {
      try {
        listener();
      } catch {
        // isolate UI errors
      }
    }
  }

  private async activeUserId(): Promise<string> {
    const session = await this.auth.getSession().catch(() => null);
    return session?.userId ?? GUEST_USER;
  }

  async initialize(): Promise<void> {
    const userId = await this.activeUserId();
    await this.recoveryManager.recoverInterruptedWorkflows(userId);
    await this.scheduler.initialize(() => this.activeUserId());
    this.emitChange();
  }

  dispose(): void {
    this.scheduler.dispose();
  }

  async listWorkflows(statusFilter?: WorkflowStatus): Promise<WorkflowRecord[]> {
    const userId = await this.activeUserId();
    return this.repo.listWorkflows(userId, statusFilter);
  }

  async getWorkflow(workflowId: string): Promise<WorkflowRecord | null> {
    const userId = await this.activeUserId();
    return this.repo.getWorkflowById(userId, workflowId);
  }

  async createWorkflow(params: {
    objective: string;
    preferredCategory?: WorkflowDomainCategory;
    priority?: TaskPriority;
    autoStart?: boolean;
  }): Promise<PlannedWorkflowResult> {
    const userId = await this.activeUserId();
    const planned = await this.planner.planFromObjective({
      userId,
      objective: params.objective,
      preferredCategory: params.preferredCategory,
      priority: params.priority,
    });

    await this.repo.createWorkflow(planned.workflow);
    if (planned.workflow.requiresApproval) {
      await this.approvalManager.createPendingApproval(planned.workflow);
    }

    await domainEventBus.emit({
      type: 'WORKFLOW_CREATED',
      entityId: planned.workflow.id,
      dedupeKey: `WF_CREATED:${planned.workflow.id}`,
      payload: {
        title: planned.workflow.title,
        requiresApproval: planned.workflow.requiresApproval,
      },
    });

    if (params.autoStart && !planned.workflow.requiresApproval) {
      const executed = await this.executor.executeWorkflow(userId, planned.workflow.id);
      if (executed) {
        planned.workflow = executed;
      }
    }

    this.emitChange();
    return planned;
  }

  async createWorkflowFromTemplate(
    templateId: string,
    customObjective?: string,
  ): Promise<WorkflowRecord> {
    const userId = await this.activeUserId();
    const templates = await this.templateManager.listTemplates(userId);
    const tpl = templates.find((t) => t.id === templateId || t.slug === templateId);
    if (!tpl) {
      throw new Error(`Workflow template "${templateId}" was not found.`);
    }
    const wf = this.planner.materializeFromTemplate(userId, tpl, customObjective);
    await this.repo.createWorkflow(wf);
    if (wf.requiresApproval) {
      await this.approvalManager.createPendingApproval(wf);
    }
    this.emitChange();
    return wf;
  }

  async approveWorkflow(
    workflowId: string,
    decision: 'approve' | 'reject',
  ): Promise<WorkflowRecord | null> {
    const userId = await this.activeUserId();
    const updated = await this.approvalManager.decideApproval(userId, workflowId, decision);
    if (updated && decision === 'approve') {
      await domainEventBus.emit({
        type: 'WORKFLOW_APPROVED',
        entityId: workflowId,
        dedupeKey: `WF_APPROVED:${workflowId}:${updated.planVersionHash}`,
        payload: { title: updated.title },
      });
    }
    this.emitChange();
    return updated;
  }

  async startWorkflow(workflowId: string): Promise<WorkflowRecord | null> {
    const userId = await this.activeUserId();
    const result = await this.executor.executeWorkflow(userId, workflowId);
    if (result?.status === 'COMPLETED') {
      await domainEventBus.emit({
        type: 'WORKFLOW_COMPLETED',
        entityId: result.id,
        dedupeKey: `WF_COMPLETED:${result.id}:${result.planVersionHash}`,
        payload: { title: result.title },
      });
    } else if (result?.status === 'FAILED') {
      await domainEventBus.emit({
        type: 'WORKFLOW_FAILED',
        entityId: result.id,
        dedupeKey: `WF_FAILED:${result.id}:${result.updatedAt}`,
        payload: { title: result.title, reason: result.failureReason },
      });
    }
    this.emitChange();
    return result;
  }

  async pauseWorkflow(workflowId: string): Promise<WorkflowRecord | null> {
    const userId = await this.activeUserId();
    this.executor.signalStop(workflowId);
    await this.repo.updateWorkflowMeta(userId, workflowId, { status: 'PAUSED' });
    this.emitChange();
    return this.repo.getWorkflowById(userId, workflowId);
  }

  async resumeWorkflow(workflowId: string): Promise<WorkflowRecord | null> {
    return this.startWorkflow(workflowId);
  }

  async cancelWorkflow(workflowId: string): Promise<WorkflowRecord | null> {
    const userId = await this.activeUserId();
    this.executor.signalStop(workflowId);
    await this.repo.updateWorkflowMeta(userId, workflowId, {
      status: 'CANCELLED',
      currentStepId: null,
    });
    this.emitChange();
    return this.repo.getWorkflowById(userId, workflowId);
  }

  async retryStep(workflowId: string, stepId: string): Promise<WorkflowRecord | null> {
    const userId = await this.activeUserId();
    const res = await this.executor.retryStep(userId, workflowId, stepId);
    this.emitChange();
    return res;
  }

  async getWorkflowProgress(workflowId: string): Promise<WorkflowProgressSummary | null> {
    const wf = await this.getWorkflow(workflowId);
    return wf ? ProgressTracker.summarize(wf) : null;
  }

  async getExecutionHistory(workflowId: string): Promise<WorkflowExecutionHistoryRecord[]> {
    const userId = await this.activeUserId();
    return this.repo.listHistory(userId, workflowId);
  }

  async listTemplates(): Promise<WorkflowTemplateRecord[]> {
    const userId = await this.activeUserId();
    return this.templateManager.listTemplates(userId);
  }

  async saveCustomTemplate(params: {
    title: string;
    description: string;
    category: WorkflowDomainCategory;
    steps: WorkflowTemplateStepSpec[];
    existingSlug?: string;
  }): Promise<WorkflowTemplateRecord> {
    const userId = await this.activeUserId();
    const saved = await this.templateManager.saveCustomTemplate({ userId, ...params });
    this.emitChange();
    return saved;
  }

  async deleteCustomTemplate(templateId: string): Promise<boolean> {
    const userId = await this.activeUserId();
    const deleted = await this.templateManager.deleteCustomTemplate(userId, templateId);
    this.emitChange();
    return deleted;
  }

  async scheduleWorkflow(params: {
    workflowId: string;
    scheduleKind: WorkflowScheduleKind;
    cronOrTime: string;
    nextRunAt?: string | null;
    triggerTaskId?: string | null;
  }): Promise<WorkflowScheduleRecord> {
    const userId = await this.activeUserId();
    const created = await this.scheduler.scheduleWorkflow({ userId, ...params });
    this.emitChange();
    return created;
  }

  async listSchedules(): Promise<WorkflowScheduleRecord[]> {
    const userId = await this.activeUserId();
    return this.repo.listSchedules(userId, false);
  }

  async getProactiveRecommendations(): Promise<
    { workflowId: string; title: string; reason: string; suggestion: string }[]
  > {
    const all = await this.listWorkflows();
    const nowMs = Date.now();
    const recs: { workflowId: string; title: string; reason: string; suggestion: string }[] = [];

    for (const wf of all) {
      const failedCount = wf.steps.filter((s) => s.status === 'FAILED').length;
      if (failedCount > 0 && wf.status !== 'CANCELLED') {
        recs.push({
          workflowId: wf.id,
          title: `Recover "${wf.title}"`,
          reason: `${failedCount} step(s) failed during execution.`,
          suggestion: 'Retry the failed step without duplicating earlier completed steps.',
        });
      } else if (
        wf.deadline &&
        new Date(wf.deadline).getTime() < nowMs &&
        wf.status !== 'COMPLETED' &&
        wf.status !== 'CANCELLED'
      ) {
        recs.push({
          workflowId: wf.id,
          title: `Delayed objective: "${wf.title}"`,
          reason: 'Workflow target deadline has passed.',
          suggestion: 'Review remaining steps or adjust deadline with your approval.',
        });
      } else if (wf.status === 'AWAITING_APPROVAL') {
        recs.push({
          workflowId: wf.id,
          title: `Approval needed: "${wf.title}"`,
          reason: wf.approvalReasons[0] ?? 'Confirmation required before bulk changes.',
          suggestion: 'Open Pending Approvals to preview and approve or reject.',
        });
      }
    }

    return recs;
  }
}

export const workflowEngine: IWorkflowEngine = new Phase7WorkflowEngine();
