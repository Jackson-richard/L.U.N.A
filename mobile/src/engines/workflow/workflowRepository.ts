import { getLunaDatabase, type SqliteExecutor } from '@/database/sqliteClient';
import type {
  WorkflowActionType,
  WorkflowApprovalRecord,
  WorkflowDependencyRecord,
  WorkflowDomainCategory,
  WorkflowExecutionHistoryRecord,
  WorkflowRecord,
  WorkflowScheduleKind,
  WorkflowScheduleRecord,
  WorkflowStatus,
  WorkflowStepRecord,
  WorkflowStepStatus,
  WorkflowTemplateRecord,
  WorkflowTemplateStepSpec,
  TaskPriority,
} from '@/core/types';

interface WorkflowRow {
  id: string;
  user_id: string;
  title: string;
  objective: string;
  category: WorkflowDomainCategory;
  priority: TaskPriority;
  status: WorkflowStatus;
  plan_version_hash: string;
  approved_version_hash: string | null;
  requires_approval: number;
  approval_reasons_json: string;
  preview_summary: string;
  deadline: string | null;
  progress_percent: number;
  current_step_id: string | null;
  failure_reason: string | null;
  created_at: string;
  updated_at: string;
  started_at: string | null;
  completed_at: string | null;
}

interface StepRow {
  id: string;
  workflow_id: string;
  user_id: string;
  step_key: string;
  step_order: number;
  action_type: WorkflowActionType;
  title: string;
  description: string;
  input_json: string;
  output_json: string | null;
  status: WorkflowStepStatus;
  condition_if_step_succeeded: string | null;
  idempotency_key: string;
  requires_confirmation: number;
  retry_count: number;
  max_retries: number;
  timeout_ms: number;
  error_message: string | null;
  started_at: string | null;
  completed_at: string | null;
  updated_at: string;
}

interface DepRow {
  id: string;
  workflow_id: string;
  user_id: string;
  step_id: string;
  depends_on_step_id: string;
}

interface HistoryRow {
  id: string;
  workflow_id: string;
  step_id: string | null;
  user_id: string;
  attempt: number;
  status: string;
  idempotency_key: string;
  detail_json: string;
  duration_ms: number;
  created_at: string;
}

interface ApprovalRow {
  id: string;
  workflow_id: string;
  user_id: string;
  plan_version_hash: string;
  decision: 'pending' | 'approved' | 'rejected' | 'invalidated';
  preview_summary: string;
  reasons_json: string;
  decided_at: string | null;
  created_at: string;
}

interface TemplateRow {
  id: string;
  user_id: string;
  slug: string;
  title: string;
  description: string;
  category: WorkflowDomainCategory;
  is_builtin: number;
  steps_json: string;
  created_at: string;
  updated_at: string;
}

interface ScheduleRow {
  id: string;
  workflow_id: string;
  template_id: string | null;
  user_id: string;
  schedule_kind: WorkflowScheduleKind;
  cron_or_time: string;
  next_run_at: string | null;
  last_run_at: string | null;
  trigger_task_id: string | null;
  trigger_lead_minutes: number;
  notification_id: string | null;
  enabled: number;
  missed_policy: 'skip' | 'run_once_recover';
  last_dispatched_key: string | null;
  created_at: string;
  updated_at: string;
}

function parseJsonSafe<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export class WorkflowRepository {
  constructor(private readonly dbProvider: () => Promise<SqliteExecutor> = getLunaDatabase) {}

  async createWorkflow(wf: WorkflowRecord): Promise<WorkflowRecord> {
    const db = await this.dbProvider();
    await db.runAsync(
      `INSERT INTO workflows (
        id, user_id, title, objective, category, priority, status,
        plan_version_hash, approved_version_hash, requires_approval,
        approval_reasons_json, preview_summary, deadline, progress_percent,
        current_step_id, failure_reason, created_at, updated_at, started_at, completed_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      wf.id,
      wf.userId,
      wf.title,
      wf.objective,
      wf.category,
      wf.priority,
      wf.status,
      wf.planVersionHash,
      wf.approvedVersionHash,
      wf.requiresApproval ? 1 : 0,
      JSON.stringify(wf.approvalReasons),
      wf.previewSummary,
      wf.deadline,
      wf.progressPercent,
      wf.currentStepId,
      wf.failureReason,
      wf.createdAt,
      wf.updatedAt,
      wf.startedAt,
      wf.completedAt,
    );

    for (const step of wf.steps) {
      await db.runAsync(
        `INSERT INTO workflow_steps (
          id, workflow_id, user_id, step_key, step_order, action_type, title, description,
          input_json, output_json, status, condition_if_step_succeeded, idempotency_key,
          requires_confirmation, retry_count, max_retries, timeout_ms, error_message,
          started_at, completed_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        step.id,
        wf.id,
        wf.userId,
        step.stepKey,
        step.stepOrder,
        step.actionType,
        step.title,
        step.description,
        JSON.stringify(step.inputJson),
        step.outputJson ? JSON.stringify(step.outputJson) : null,
        step.status,
        step.conditionIfStepSucceeded,
        step.idempotencyKey,
        step.requiresConfirmation ? 1 : 0,
        step.retryCount,
        step.maxRetries,
        step.timeoutMs,
        step.errorMessage,
        step.startedAt,
        step.completedAt,
        step.updatedAt,
      );
    }

    for (const dep of wf.dependencies) {
      await db.runAsync(
        `INSERT INTO workflow_dependencies (id, workflow_id, user_id, step_id, depends_on_step_id)
         VALUES (?, ?, ?, ?, ?)`,
        dep.id,
        wf.id,
        wf.userId,
        dep.stepId,
        dep.dependsOnStepId,
      );
    }

    return wf;
  }

  async getWorkflowById(userId: string, workflowId: string): Promise<WorkflowRecord | null> {
    const db = await this.dbProvider();
    const row = await db.getFirstAsync<WorkflowRow>(
      'SELECT * FROM workflows WHERE id = ? AND user_id = ?',
      workflowId,
      userId,
    );
    if (!row) return null;
    const [steps, deps] = await Promise.all([
      this.listStepsForWorkflow(userId, workflowId),
      this.listDepsForWorkflow(userId, workflowId),
    ]);
    return this.mapWorkflowRow(row, steps, deps);
  }

  async listWorkflows(userId: string, statusFilter?: WorkflowStatus): Promise<WorkflowRecord[]> {
    const db = await this.dbProvider();
    const rows = statusFilter
      ? await db.getAllAsync<WorkflowRow>(
          'SELECT * FROM workflows WHERE user_id = ? AND status = ? ORDER BY updated_at DESC',
          userId,
          statusFilter,
        )
      : await db.getAllAsync<WorkflowRow>(
          'SELECT * FROM workflows WHERE user_id = ? ORDER BY updated_at DESC',
          userId,
        );

    const results: WorkflowRecord[] = [];
    for (const row of rows) {
      const [steps, deps] = await Promise.all([
        this.listStepsForWorkflow(userId, row.id),
        this.listDepsForWorkflow(userId, row.id),
      ]);
      results.push(this.mapWorkflowRow(row, steps, deps));
    }
    return results;
  }

  async updateWorkflowMeta(
    userId: string,
    workflowId: string,
    patch: Partial<{
      title: string;
      status: WorkflowStatus;
      planVersionHash: string;
      approvedVersionHash: string | null;
      requiresApproval: boolean;
      progressPercent: number;
      currentStepId: string | null;
      failureReason: string | null;
      startedAt: string | null;
      completedAt: string | null;
    }>,
  ): Promise<void> {
    const existing = await this.getWorkflowById(userId, workflowId);
    if (!existing) return;
    const db = await this.dbProvider();
    const next = { ...existing, ...patch, updatedAt: new Date().toISOString() };
    await db.runAsync(
      `UPDATE workflows
         SET title = ?, status = ?, plan_version_hash = ?, approved_version_hash = ?,
             requires_approval = ?, progress_percent = ?, current_step_id = ?,
             failure_reason = ?, started_at = ?, completed_at = ?, updated_at = ?
       WHERE id = ? AND user_id = ?`,
      next.title,
      next.status,
      next.planVersionHash,
      next.approvedVersionHash,
      next.requiresApproval ? 1 : 0,
      next.progressPercent,
      next.currentStepId,
      next.failureReason,
      next.startedAt,
      next.completedAt,
      next.updatedAt,
      workflowId,
      userId,
    );
  }

  async updateStep(userId: string, step: WorkflowStepRecord): Promise<void> {
    const db = await this.dbProvider();
    await db.runAsync(
      `UPDATE workflow_steps
         SET status = ?, input_json = ?, output_json = ?, retry_count = ?,
             error_message = ?, started_at = ?, completed_at = ?, updated_at = ?
       WHERE id = ? AND user_id = ?`,
      step.status,
      JSON.stringify(step.inputJson),
      step.outputJson ? JSON.stringify(step.outputJson) : null,
      step.retryCount,
      step.errorMessage,
      step.startedAt,
      step.completedAt,
      new Date().toISOString(),
      step.id,
      userId,
    );
  }

  async hasSuccessfulExecution(idempotencyKey: string): Promise<WorkflowExecutionHistoryRecord | null> {
    const db = await this.dbProvider();
    const row = await db.getFirstAsync<HistoryRow>(
      "SELECT * FROM workflow_execution_history WHERE idempotency_key = ? AND status = 'COMPLETED' LIMIT 1",
      idempotencyKey,
    );
    return row ? this.mapHistoryRow(row) : null;
  }

  async appendHistory(entry: WorkflowExecutionHistoryRecord): Promise<void> {
    const db = await this.dbProvider();
    await db.runAsync(
      `INSERT INTO workflow_execution_history (
        id, workflow_id, step_id, user_id, attempt, status, idempotency_key,
        detail_json, duration_ms, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      entry.id,
      entry.workflowId,
      entry.stepId,
      entry.userId,
      entry.attempt,
      entry.status,
      entry.idempotencyKey,
      JSON.stringify(entry.detail),
      entry.durationMs,
      entry.createdAt,
    );
  }

  async listHistory(userId: string, workflowId: string): Promise<WorkflowExecutionHistoryRecord[]> {
    const db = await this.dbProvider();
    const rows = await db.getAllAsync<HistoryRow>(
      'SELECT * FROM workflow_execution_history WHERE workflow_id = ? AND user_id = ? ORDER BY created_at DESC LIMIT 40',
      workflowId,
      userId,
    );
    return rows.map((r) => this.mapHistoryRow(r));
  }

  async saveApproval(record: WorkflowApprovalRecord): Promise<void> {
    const db = await this.dbProvider();
    await db.runAsync(
      `INSERT OR REPLACE INTO workflow_approvals (
        id, workflow_id, user_id, plan_version_hash, decision, preview_summary,
        reasons_json, decided_at, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      record.id,
      record.workflowId,
      record.userId,
      record.planVersionHash,
      record.decision,
      record.previewSummary,
      JSON.stringify(record.reasons),
      record.decidedAt,
      record.createdAt,
    );
  }

  async getLatestApproval(userId: string, workflowId: string): Promise<WorkflowApprovalRecord | null> {
    const db = await this.dbProvider();
    const row = await db.getFirstAsync<ApprovalRow>(
      'SELECT * FROM workflow_approvals WHERE workflow_id = ? AND user_id = ? ORDER BY created_at DESC LIMIT 1',
      workflowId,
      userId,
    );
    if (!row) return null;
    return {
      id: row.id,
      workflowId: row.workflow_id,
      userId: row.user_id,
      planVersionHash: row.plan_version_hash,
      decision: row.decision,
      previewSummary: row.preview_summary,
      reasons: parseJsonSafe<string[]>(row.reasons_json, []),
      decidedAt: row.decided_at,
      createdAt: row.created_at,
    };
  }

  async upsertTemplate(tpl: WorkflowTemplateRecord): Promise<WorkflowTemplateRecord> {
    const db = await this.dbProvider();
    await db.runAsync(
      `INSERT INTO workflow_templates (
        id, user_id, slug, title, description, category, is_builtin, steps_json, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(user_id, slug) DO UPDATE SET
        title = excluded.title,
        description = excluded.description,
        category = excluded.category,
        steps_json = excluded.steps_json,
        updated_at = excluded.updated_at`,
      tpl.id,
      tpl.userId,
      tpl.slug,
      tpl.title,
      tpl.description,
      tpl.category,
      tpl.isBuiltin ? 1 : 0,
      JSON.stringify(tpl.steps),
      tpl.createdAt,
      tpl.updatedAt,
    );
    return tpl;
  }

  async listTemplates(userId: string): Promise<WorkflowTemplateRecord[]> {
    const db = await this.dbProvider();
    const rows = await db.getAllAsync<TemplateRow>(
      'SELECT * FROM workflow_templates WHERE user_id = ? ORDER BY is_builtin DESC, title ASC',
      userId,
    );
    return rows.map((r) => ({
      id: r.id,
      userId: r.user_id,
      slug: r.slug,
      title: r.title,
      description: r.description,
      category: r.category,
      isBuiltin: Boolean(r.is_builtin),
      steps: parseJsonSafe<WorkflowTemplateStepSpec[]>(r.steps_json, []),
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    }));
  }

  async deleteTemplate(userId: string, templateId: string): Promise<boolean> {
    const db = await this.dbProvider();
    const res = await db.runAsync(
      'DELETE FROM workflow_templates WHERE id = ? AND user_id = ? AND is_builtin = 0',
      templateId,
      userId,
    );
    return res.changes > 0;
  }

  async upsertSchedule(sched: WorkflowScheduleRecord): Promise<WorkflowScheduleRecord> {
    const db = await this.dbProvider();
    await db.runAsync(
      `INSERT OR REPLACE INTO workflow_schedules (
        id, workflow_id, template_id, user_id, schedule_kind, cron_or_time,
        next_run_at, last_run_at, trigger_task_id, trigger_lead_minutes,
        notification_id, enabled, missed_policy, last_dispatched_key, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      sched.id,
      sched.workflowId,
      sched.templateId,
      sched.userId,
      sched.scheduleKind,
      sched.cronOrTime,
      sched.nextRunAt,
      sched.lastRunAt,
      sched.triggerTaskId,
      sched.triggerLeadMinutes,
      sched.notificationId,
      sched.enabled ? 1 : 0,
      sched.missedPolicy,
      sched.lastDispatchedKey,
      sched.createdAt,
      sched.updatedAt,
    );
    return sched;
  }

  async listSchedules(userId: string, enabledOnly: boolean = false): Promise<WorkflowScheduleRecord[]> {
    const db = await this.dbProvider();
    const rows = enabledOnly
      ? await db.getAllAsync<ScheduleRow>(
          'SELECT * FROM workflow_schedules WHERE user_id = ? AND enabled = 1 ORDER BY next_run_at ASC',
          userId,
        )
      : await db.getAllAsync<ScheduleRow>(
          'SELECT * FROM workflow_schedules WHERE user_id = ? ORDER BY created_at DESC',
          userId,
        );
    return rows.map((r) => ({
      id: r.id,
      workflowId: r.workflow_id,
      templateId: r.template_id,
      userId: r.user_id,
      scheduleKind: r.schedule_kind,
      cronOrTime: r.cron_or_time,
      nextRunAt: r.next_run_at,
      lastRunAt: r.last_run_at,
      triggerTaskId: r.trigger_task_id,
      triggerLeadMinutes: r.trigger_lead_minutes,
      notificationId: r.notification_id,
      enabled: Boolean(r.enabled),
      missedPolicy: r.missed_policy,
      lastDispatchedKey: r.last_dispatched_key,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    }));
  }

  private async listStepsForWorkflow(userId: string, workflowId: string): Promise<WorkflowStepRecord[]> {
    const db = await this.dbProvider();
    const rows = await db.getAllAsync<StepRow>(
      'SELECT * FROM workflow_steps WHERE workflow_id = ? AND user_id = ? ORDER BY step_order ASC',
      workflowId,
      userId,
    );
    return rows.map((r) => ({
      id: r.id,
      workflowId: r.workflow_id,
      userId: r.user_id,
      stepKey: r.step_key,
      stepOrder: r.step_order,
      actionType: r.action_type,
      title: r.title,
      description: r.description,
      inputJson: parseJsonSafe<Record<string, unknown>>(r.input_json, {}),
      outputJson: r.output_json ? parseJsonSafe<Record<string, unknown>>(r.output_json, {}) : null,
      status: r.status,
      conditionIfStepSucceeded: r.condition_if_step_succeeded,
      idempotencyKey: r.idempotency_key,
      requiresConfirmation: Boolean(r.requires_confirmation),
      retryCount: r.retry_count,
      maxRetries: r.max_retries,
      timeoutMs: r.timeout_ms,
      errorMessage: r.error_message,
      startedAt: r.started_at,
      completedAt: r.completed_at,
      updatedAt: r.updated_at,
    }));
  }

  private async listDepsForWorkflow(
    userId: string,
    workflowId: string,
  ): Promise<WorkflowDependencyRecord[]> {
    const db = await this.dbProvider();
    const rows = await db.getAllAsync<DepRow>(
      'SELECT * FROM workflow_dependencies WHERE workflow_id = ? AND user_id = ?',
      workflowId,
      userId,
    );
    return rows.map((r) => ({
      id: r.id,
      workflowId: r.workflow_id,
      userId: r.user_id,
      stepId: r.step_id,
      dependsOnStepId: r.depends_on_step_id,
    }));
  }

  private mapWorkflowRow(
    row: WorkflowRow,
    steps: WorkflowStepRecord[],
    dependencies: WorkflowDependencyRecord[],
  ): WorkflowRecord {
    return {
      id: row.id,
      userId: row.user_id,
      title: row.title,
      objective: row.objective,
      category: row.category,
      priority: row.priority,
      status: row.status,
      planVersionHash: row.plan_version_hash,
      approvedVersionHash: row.approved_version_hash,
      requiresApproval: Boolean(row.requires_approval),
      approvalReasons: parseJsonSafe<string[]>(row.approval_reasons_json, []),
      previewSummary: row.preview_summary,
      deadline: row.deadline,
      progressPercent: row.progress_percent,
      currentStepId: row.current_step_id,
      failureReason: row.failure_reason,
      steps,
      dependencies,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      startedAt: row.started_at,
      completedAt: row.completed_at,
    };
  }

  private mapHistoryRow(r: HistoryRow): WorkflowExecutionHistoryRecord {
    return {
      id: r.id,
      workflowId: r.workflow_id,
      stepId: r.step_id,
      userId: r.user_id,
      attempt: r.attempt,
      status: r.status,
      idempotencyKey: r.idempotency_key,
      detail: parseJsonSafe<Record<string, unknown>>(r.detail_json, {}),
      durationMs: r.duration_ms,
      createdAt: r.created_at,
    };
  }
}

export const workflowRepository = new WorkflowRepository();
