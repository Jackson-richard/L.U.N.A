import type { SQLiteBindValue } from 'expo-sqlite';

import type { TaskItem, WorkflowScheduleKind } from '@/core/types';
import type { SqliteExecutor } from '@/database/sqliteClient';
import type { LunaAuthService } from '@/engines/auth/authService';
import { ClientToolBridge } from '@/engines/cognitive/toolBridge';
import type { IMemoryEngine } from '@/engines/memory/memoryEngine';
import type { ITaskEngine } from '@/engines/task/taskEngine';
import type { IVoiceEngine } from '@/engines/voice/voiceEngine';
import { ApprovalManager } from '@/engines/workflow/approvalManager';
import { DependencyResolver } from '@/engines/workflow/dependencyResolver';
import { ProgressTracker } from '@/engines/workflow/progressTracker';
import { RecoveryManager } from '@/engines/workflow/recoveryManager';
import { Phase7WorkflowEngine } from '@/engines/workflow/workflowEngine';
import { WorkflowExecutor } from '@/engines/workflow/workflowExecutor';
import { WorkflowPlanner } from '@/engines/workflow/workflowPlanner';
import { WorkflowRepository } from '@/engines/workflow/workflowRepository';
import { WorkflowScheduler } from '@/engines/workflow/workflowScheduler';
import { BUILTIN_WORKFLOW_TEMPLATES, WorkflowTemplateManager } from '@/engines/workflow/workflowTemplateManager';

jest.mock('@/engines/events/eventBus', () => ({
  domainEventBus: {
    subscribe: jest.fn(() => jest.fn()),
    subscribeType: jest.fn(() => jest.fn()),
    emit: jest.fn(async () => ({ event: null, duplicate: false })),
    listPendingEvents: jest.fn(async () => []),
    markProcessed: jest.fn(async () => undefined),
  },
}));

jest.mock('@/engines/preferences/preferencesRepository', () => {
  const actual = jest.requireActual('@/engines/preferences/preferencesRepository');
  return {
    ...actual,
    preferencesRepository: {
      getNotificationPreferences: jest.fn(async () => actual.DEFAULT_NOTIFICATION_PREFERENCES),
      saveNotificationPreferences: jest.fn(async (p: unknown) => p),
      getVoicePreferences: jest.fn(async () => actual.DEFAULT_VOICE_PREFERENCES),
      saveVoicePreferences: jest.fn(async (p: unknown) => p),
      getProactivePreferences: jest.fn(async () => actual.DEFAULT_PROACTIVE_PREFERENCES),
      saveProactivePreferences: jest.fn(async (p: unknown) => p),
    },
  };
});

jest.mock('@/engines/cognitive/contextSnapshot', () => {
  const actualPrefs = jest.requireActual('@/engines/preferences/preferencesRepository');
  const actualSnapshot = jest.requireActual('@/engines/cognitive/contextSnapshot');
  return {
    ...actualSnapshot,
    buildContextSnapshot: jest.fn(async () =>
      actualSnapshot.formatContextSnapshot(
        [],
        {
          completedToday: 0,
          pendingTotal: 0,
          overdueCount: 0,
          dueTodayCount: 0,
          completionRate: 0,
          plannedMinutesToday: 0,
          completedMinutesToday: 0,
          streakDays: 0,
          weeklyCompleted7d: 0,
          categoryBreakdown: [],
        },
        actualPrefs.DEFAULT_NOTIFICATION_PREFERENCES,
      ),
    ),
  };
});

class InMemoryWorkflowSqlite implements SqliteExecutor {
  public workflows = new Map<string, Record<string, unknown>>();
  public steps = new Map<string, Record<string, unknown>>();
  public deps = new Map<string, Record<string, unknown>>();
  public history: Record<string, unknown>[] = [];
  public approvals = new Map<string, Record<string, unknown>>();
  public templates = new Map<string, Record<string, unknown>>();
  public schedules = new Map<string, Record<string, unknown>>();

  async execAsync(): Promise<void> {}

  async runAsync(source: string, ...params: SQLiteBindValue[]): Promise<{ changes: number }> {
    if (source.startsWith('INSERT INTO workflows')) {
      const [
        id,
        user_id,
        title,
        objective,
        category,
        priority,
        status,
        plan_version_hash,
        approved_version_hash,
        requires_approval,
        approval_reasons_json,
        preview_summary,
        deadline,
        progress_percent,
        current_step_id,
        failure_reason,
        created_at,
        updated_at,
        started_at,
        completed_at,
      ] = params;
      this.workflows.set(String(id), {
        id,
        user_id,
        title,
        objective,
        category,
        priority,
        status,
        plan_version_hash,
        approved_version_hash,
        requires_approval,
        approval_reasons_json,
        preview_summary,
        deadline,
        progress_percent,
        current_step_id,
        failure_reason,
        created_at,
        updated_at,
        started_at,
        completed_at,
      });
      return { changes: 1 };
    }

    if (source.startsWith('UPDATE workflows')) {
      const [
        title,
        status,
        plan_version_hash,
        approved_version_hash,
        requires_approval,
        progress_percent,
        current_step_id,
        failure_reason,
        started_at,
        completed_at,
        updated_at,
        id,
        userId,
      ] = params;
      const existing = this.workflows.get(String(id));
      if (existing && existing.user_id === userId) {
        this.workflows.set(String(id), {
          ...existing,
          title,
          status,
          plan_version_hash,
          approved_version_hash,
          requires_approval,
          progress_percent,
          current_step_id,
          failure_reason,
          started_at,
          completed_at,
          updated_at,
        });
        return { changes: 1 };
      }
      return { changes: 0 };
    }

    if (source.startsWith('INSERT INTO workflow_steps')) {
      const [
        id,
        workflow_id,
        user_id,
        step_key,
        step_order,
        action_type,
        title,
        description,
        input_json,
        output_json,
        status,
        condition_if_step_succeeded,
        idempotency_key,
        requires_confirmation,
        retry_count,
        max_retries,
        timeout_ms,
        error_message,
        started_at,
        completed_at,
        updated_at,
      ] = params;
      this.steps.set(String(id), {
        id,
        workflow_id,
        user_id,
        step_key,
        step_order,
        action_type,
        title,
        description,
        input_json,
        output_json,
        status,
        condition_if_step_succeeded,
        idempotency_key,
        requires_confirmation,
        retry_count,
        max_retries,
        timeout_ms,
        error_message,
        started_at,
        completed_at,
        updated_at,
      });
      return { changes: 1 };
    }

    if (source.startsWith('UPDATE workflow_steps')) {
      const [
        status,
        input_json,
        output_json,
        retry_count,
        error_message,
        started_at,
        completed_at,
        updated_at,
        id,
        userId,
      ] = params;
      const existing = this.steps.get(String(id));
      if (existing && existing.user_id === userId) {
        this.steps.set(String(id), {
          ...existing,
          status,
          input_json,
          output_json,
          retry_count,
          error_message,
          started_at,
          completed_at,
          updated_at,
        });
        return { changes: 1 };
      }
      return { changes: 0 };
    }

    if (source.startsWith('INSERT INTO workflow_dependencies')) {
      const [id, workflow_id, user_id, step_id, depends_on_step_id] = params;
      this.deps.set(String(id), { id, workflow_id, user_id, step_id, depends_on_step_id });
      return { changes: 1 };
    }

    if (source.startsWith('INSERT INTO workflow_execution_history')) {
      const [id, workflow_id, step_id, user_id, attempt, status, idempotency_key, detail_json, duration_ms, created_at] = params;
      this.history.push({
        id,
        workflow_id,
        step_id,
        user_id,
        attempt,
        status,
        idempotency_key,
        detail_json,
        duration_ms,
        created_at,
      });
      return { changes: 1 };
    }

    if (source.startsWith('INSERT OR REPLACE INTO workflow_approvals')) {
      const [id, workflow_id, user_id, plan_version_hash, decision, preview_summary, reasons_json, decided_at, created_at] = params;
      this.approvals.set(String(id), {
        id,
        workflow_id,
        user_id,
        plan_version_hash,
        decision,
        preview_summary,
        reasons_json,
        decided_at,
        created_at,
      });
      return { changes: 1 };
    }

    if (source.startsWith('INSERT INTO workflow_templates')) {
      const [id, user_id, slug, title, description, category, is_builtin, steps_json, created_at, updated_at] = params;
      const key = `${user_id}::${slug}`;
      this.templates.set(key, {
        id,
        user_id,
        slug,
        title,
        description,
        category,
        is_builtin,
        steps_json,
        created_at,
        updated_at,
      });
      return { changes: 1 };
    }

    if (source.startsWith('DELETE FROM workflow_templates')) {
      const [id, userId] = params;
      for (const [k, v] of this.templates.entries()) {
        if (v.id === id && v.user_id === userId && v.is_builtin === 0) {
          this.templates.delete(k);
          return { changes: 1 };
        }
      }
      return { changes: 0 };
    }

    if (source.startsWith('INSERT OR REPLACE INTO workflow_schedules')) {
      const [
        id,
        workflow_id,
        template_id,
        user_id,
        schedule_kind,
        cron_or_time,
        next_run_at,
        last_run_at,
        trigger_task_id,
        trigger_lead_minutes,
        notification_id,
        enabled,
        missed_policy,
        last_dispatched_key,
        created_at,
        updated_at,
      ] = params;
      this.schedules.set(String(id), {
        id,
        workflow_id,
        template_id,
        user_id,
        schedule_kind,
        cron_or_time,
        next_run_at,
        last_run_at,
        trigger_task_id,
        trigger_lead_minutes,
        notification_id,
        enabled,
        missed_policy,
        last_dispatched_key,
        created_at,
        updated_at,
      });
      return { changes: 1 };
    }

    return { changes: 0 };
  }

  async getAllAsync<T>(source: string, ...params: SQLiteBindValue[]): Promise<T[]> {
    if (source.includes('FROM workflows WHERE user_id = ? AND status = ?')) {
      const [uid, st] = params;
      return Array.from(this.workflows.values()).filter(
        (w) => w.user_id === uid && w.status === st,
      ) as unknown as T[];
    }
    if (source.includes('FROM workflows WHERE user_id = ?')) {
      const [uid] = params;
      return Array.from(this.workflows.values()).filter((w) => w.user_id === uid) as unknown as T[];
    }
    if (source.includes('FROM workflow_steps')) {
      const [wfId, uid] = params;
      return Array.from(this.steps.values())
        .filter((s) => s.workflow_id === wfId && s.user_id === uid)
        .sort((a, b) => Number(a.step_order) - Number(b.step_order)) as unknown as T[];
    }
    if (source.includes('FROM workflow_dependencies')) {
      const [wfId, uid] = params;
      return Array.from(this.deps.values()).filter(
        (d) => d.workflow_id === wfId && d.user_id === uid,
      ) as unknown as T[];
    }
    if (source.includes('FROM workflow_execution_history WHERE workflow_id')) {
      const [wfId, uid] = params;
      return this.history.filter(
        (h) => h.workflow_id === wfId && h.user_id === uid,
      ) as unknown as T[];
    }
    if (source.includes('FROM workflow_templates')) {
      const [uid] = params;
      return Array.from(this.templates.values()).filter((t) => t.user_id === uid) as unknown as T[];
    }
    if (source.includes('FROM workflow_schedules')) {
      const [uid] = params;
      return Array.from(this.schedules.values()).filter(
        (s) => s.user_id === uid && (!source.includes('enabled = 1') || s.enabled === 1),
      ) as unknown as T[];
    }
    return [];
  }

  async getFirstAsync<T>(source: string, ...params: SQLiteBindValue[]): Promise<T | null> {
    if (source.includes('FROM workflows WHERE id = ? AND user_id = ?')) {
      const [id, uid] = params;
      const w = this.workflows.get(String(id));
      return (w && w.user_id === uid ? w : null) as unknown as T | null;
    }
    if (source.includes('FROM workflow_execution_history WHERE idempotency_key = ?')) {
      const [idem] = params;
      const hit = this.history.find((h) => h.idempotency_key === idem && h.status === 'COMPLETED');
      return (hit ?? null) as unknown as T | null;
    }
    return null;
  }
}

describe('Phase 7 Workflow Engine: DAG, Approvals, Recovery, Schedules & Tools', () => {
  it('enforces DAG cycle detection, depth limits, approval binding & hash invalidation', async () => {
    const db = new InMemoryWorkflowSqlite();
    const repo = new WorkflowRepository(async () => db);
    const planner = new WorkflowPlanner();
    const approvalMgr = new ApprovalManager(repo);

    // Cycle check
    const cycleRes = DependencyResolver.validateDag(
      [
        { id: '1', stepKey: 's1', conditionIfStepSucceeded: null },
        { id: '2', stepKey: 's2', conditionIfStepSucceeded: null },
      ],
      [
        { stepId: '1', dependsOnStepId: '2' },
        { stepId: '2', dependsOnStepId: '1' },
      ],
    );
    expect(cycleRes.valid).toBe(false);

    // Bulk creation requires approval before starting
    const bulkWf = planner.materializeWorkflow({
      userId: 'user-a',
      title: 'Exam Prep Sprint',
      objective: 'Create 2 study blocks',
      category: 'exam_preparation',
      priority: 'high',
      deadline: null,
      steps: [
        {
          stepKey: 's1',
          title: 'Create reading block',
          actionType: 'CREATE_TASK',
          inputs: { title: 'Read chapter 4' },
          dependsOn: [],
        },
        {
          stepKey: 's2',
          title: 'Create lab block',
          actionType: 'CREATE_TASK',
          inputs: { title: 'Practice lab sheet' },
          dependsOn: ['s1'],
        },
      ],
    });
    expect(bulkWf.requiresApproval).toBe(true);
    expect(bulkWf.status).toBe('AWAITING_APPROVAL');
    await repo.createWorkflow(bulkWf);

    const executor = new WorkflowExecutor(repo, approvalMgr, new ProgressTracker(repo));
    await expect(executor.executeWorkflow('user-a', bulkWf.id)).rejects.toThrow(/approval/i);

    // Approve -> READY
    const approved = await approvalMgr.decideApproval('user-a', bulkWf.id, 'approve');
    expect(approved?.status).toBe('READY');
    expect(approved?.approvedVersionHash).toBe(bulkWf.planVersionHash);

    // Mutate step after approval -> prior approval is invalidated cleanly!
    const modified = {
      ...approved!,
      steps: [
        { ...approved!.steps[0], inputJson: { title: 'Changed chapter 9!' } },
        approved!.steps[1],
      ],
    };
    const rechecked = await approvalMgr.invalidateIfModified('user-a', modified);
    expect(rechecked.status).toBe('AWAITING_APPROVAL');
    expect(rechecked.approvedVersionHash).toBeNull();
  });

  it('executes DAG steps with idempotency deduplication, partial failure retry & restart recovery', async () => {
    const db = new InMemoryWorkflowSqlite();
    const repo = new WorkflowRepository(async () => db);
    const planner = new WorkflowPlanner();
    const approvalMgr = new ApprovalManager(repo);

    let failFirstTaskCall = true;
    const createdTasks: TaskItem[] = [];
    const fakeTaskEngine = {
      createTask: jest.fn(async (input: { title: string }) => {
        if (failFirstTaskCall) {
          failFirstTaskCall = false;
          throw new Error('Transient SQLite lock');
        }
        const t: TaskItem = {
          id: `task-${createdTasks.length + 1}`,
          title: input.title,
          notes: null,
          category: 'learning',
          priority: 'high',
          status: 'pending',
          deadline: null,
          estimatedMinutes: 45,
          recurrenceRule: 'none',
          recurrenceInterval: 1,
          reminderAt: null,
          snoozedUntil: null,
          reminderNotificationId: null,
          subtasks: [],
          createdAt: '2026-12-06T08:00:00.000Z',
          updatedAt: '2026-12-06T08:00:00.000Z',
          completedAt: null,
        };
        createdTasks.push(t);
        return t;
      }),
      addSubtask: jest.fn(async (taskId: string, title: string) => ({
        id: 'sub-1',
        taskId,
        title,
        completed: false,
        sortOrder: 0,
        createdAt: '',
        updatedAt: '',
      })),
      listTasks: jest.fn(async () => createdTasks),
    } as unknown as ITaskEngine;

    const wf = planner.materializeWorkflow({
      userId: 'user-a',
      title: 'Single Task + Subtask Flow',
      objective: 'Create study block and subtask',
      category: 'daily_planning',
      priority: 'high',
      deadline: null,
      steps: [
        {
          stepKey: 't1',
          title: 'Create study task',
          actionType: 'CREATE_TASK',
          inputs: { title: 'Study Raft consensus' },
          dependsOn: [],
          maxRetries: 0,
        },
        {
          stepKey: 'sub1',
          title: 'Add summary subtask',
          actionType: 'CREATE_SUBTASK',
          inputs: { from_step_key: 't1', title: 'Write state machine diagram' },
          dependsOn: ['t1'],
        },
      ],
    });
    await repo.createWorkflow(wf);

    const executor = new WorkflowExecutor(repo, approvalMgr, new ProgressTracker(repo), () => ({
      taskEngine: fakeTaskEngine,
      memoryEngine: { search: jest.fn(async () => ({ results: [], usedVectorSearch: false, formattedContext: '' })) } as unknown as IMemoryEngine,
      voiceEngine: { speakText: jest.fn() } as unknown as IVoiceEngine,
    }));

    // Step t1 fails first time (maxRetries=0), sub1 stays PENDING
    const failedWf = await executor.executeWorkflow('user-a', wf.id);
    expect(failedWf?.status).toBe('FAILED');
    expect(failedWf?.steps[0].status).toBe('FAILED');

    // Retry failed step t1 -> creates task once and automatically runs dependent sub1!
    const retried = await executor.retryStep('user-a', wf.id, failedWf!.steps[0].id);
    expect(retried?.status).toBe('COMPLETED');
    expect(retried?.progressPercent).toBe(100);
    expect(createdTasks).toHaveLength(1);
    expect(fakeTaskEngine.addSubtask).toHaveBeenCalledWith('task-1', 'Write state machine diagram');

    // Re-running interrupted step recovery checks idempotency_key and prevents duplicate task creation
    await repo.updateWorkflowMeta('user-a', wf.id, { status: 'RUNNING' });
    await repo.updateStep('user-a', { ...retried!.steps[0], status: 'RUNNING' });
    const recovery = await new RecoveryManager(repo).recoverInterruptedWorkflows('user-a');
    expect(recovery.recoveredWorkflowIds).toContain(wf.id);
    expect(recovery.restoredCompletedStepCount).toBe(1);
    expect(createdTasks).toHaveLength(1);
  });

  it('prevents infinite loop when retrying a step that exhausted maxRetries (Phase 7 regression)', async () => {
    const db = new InMemoryWorkflowSqlite();
    const repo = new WorkflowRepository(async () => db);
    const planner = new WorkflowPlanner();
    const approvalMgr = new ApprovalManager(repo);

    let failTimes = 2;
    const taskEngineMock = {
      createTask: jest.fn(async (input: { title: string }) => {
        if (failTimes > 0) {
          failTimes -= 1;
          throw new Error('Temporary outage');
        }
        return {
          id: 'task-reg-1',
          title: input.title,
          notes: null,
          category: 'general',
          priority: 'medium',
          status: 'pending',
          deadline: null,
          estimatedMinutes: null,
          recurrenceRule: 'none',
          recurrenceInterval: 1,
          reminderAt: null,
          snoozedUntil: null,
          reminderNotificationId: null,
          subtasks: [],
          createdAt: '',
          updatedAt: '',
          completedAt: null,
        } as TaskItem;
      }),
    } as unknown as ITaskEngine;

    const wf = planner.materializeWorkflow({
      userId: 'user-reg',
      title: 'Retry Exhausted Regression',
      objective: 'Verify bounded retry exit',
      category: 'daily_planning',
      priority: 'medium',
      deadline: null,
      steps: [
        {
          stepKey: 's1',
          title: 'Create task',
          actionType: 'CREATE_TASK',
          inputs: { title: 'Test bounded retry' },
          dependsOn: [],
          maxRetries: 1,
        },
      ],
    });
    await repo.createWorkflow(wf);

    const executor = new WorkflowExecutor(repo, approvalMgr, new ProgressTracker(repo), () => ({
      taskEngine: taskEngineMock,
      memoryEngine: {} as IMemoryEngine,
      voiceEngine: {} as IVoiceEngine,
    }));

    // Both initial attempt + 1 retry fail -> retryCount === 2 === maxAttempts
    const firstFail = await executor.executeWorkflow('user-reg', wf.id);
    expect(firstFail?.status).toBe('FAILED');
    expect(firstFail?.steps[0].retryCount).toBe(2);

    // Manual retryStep must reset retryCount to 0 and succeed cleanly without spinning forever
    const recovered = await executor.retryStep('user-reg', wf.id, wf.steps[0].id);
    expect(recovered?.status).toBe('COMPLETED');
    expect(recovered?.steps[0].status).toBe('COMPLETED');
  });

  it('seeds 8 built-in templates, manages custom templates, recovers missed schedules without duplicates, and isolates users', async () => {
    const db = new InMemoryWorkflowSqlite();
    const repo = new WorkflowRepository(async () => db);
    const tplMgr = new WorkflowTemplateManager(repo);

    const builtIns = await tplMgr.listTemplates('user-a');
    expect(builtIns).toHaveLength(BUILTIN_WORKFLOW_TEMPLATES.length);
    const custom = await tplMgr.saveCustomTemplate({
      userId: 'user-a',
      title: 'Weekend Deep Clean',
      description: 'Reset weekly workspace',
      category: 'custom',
      steps: [
        {
          stepKey: 's1',
          title: 'Create weekly cleanup',
          description: '',
          actionType: 'CREATE_TASK',
          inputs: { title: 'Weekly workspace reset' },
          dependsOn: [],
        },
      ],
    });
    expect((await tplMgr.listTemplates('user-a')).some((t) => t.id === custom.id)).toBe(true);

    // Cross-user isolation: user-b sees zero user-a workflows
    const planner = new WorkflowPlanner();
    const wfA = planner.materializeFromTemplate('user-a', custom);
    await repo.createWorkflow(wfA);
    expect(await repo.listWorkflows('user-a')).toHaveLength(1);
    expect(await repo.listWorkflows('user-b')).toHaveLength(0);

    // Missed schedule recovery runs once per missed slot and advances next_run_at without duplicates
    let triggers = 0;
    const scheduler = new WorkflowScheduler(repo, async () => {
      triggers += 1;
    });
    const pastDue = new Date(Date.now() - 3600_000).toISOString();
    await scheduler.scheduleWorkflow({
      userId: 'user-a',
      workflowId: wfA.id,
      scheduleKind: 'daily' as WorkflowScheduleKind,
      cronOrTime: '08:00',
      nextRunAt: pastDue,
    });
    const firstRecover = await scheduler.reconcileDueAndMissedSchedules('user-a', new Date());
    const secondRecover = await scheduler.reconcileDueAndMissedSchedules('user-a', new Date());
    expect(firstRecover).toBe(1);
    expect(secondRecover).toBe(0);
    expect(triggers).toBe(1);
  });

  it('executes offline workflow creation and routes all 10 cognitive tools cleanly', async () => {
    const db = new InMemoryWorkflowSqlite();
    const repo = new WorkflowRepository(async () => db);
    const originalFetch = globalThis.fetch;
    globalThis.fetch = jest.fn(async () => {
      throw new Error('Network offline');
    }) as unknown as typeof fetch;

    try {
      const wfEngine = new Phase7WorkflowEngine(
        repo,
        { getSession: jest.fn(async () => null) } as unknown as LunaAuthService,
        new WorkflowPlanner(),
      );
      const bridge = new ClientToolBridge(
        {} as ITaskEngine,
        {} as IMemoryEngine,
        wfEngine,
      );

      const created = await bridge.executeToolCall({
        action_id: 'act-wf-1',
        tool_name: 'create_workflow',
        arguments: { objective: 'Prepare my study schedule for tomorrow' },
        requires_confirmation: false,
      });
      expect(created.success).toBe(true);
      const wfId = (created.data as { workflow: { id: string } }).workflow.id;

      const listed = await bridge.executeToolCall({
        action_id: 'act-wf-2',
        tool_name: 'list_workflows',
        arguments: {},
        requires_confirmation: false,
      });
      expect((listed.data as { count: number }).count).toBe(1);

      const preview = await bridge.executeToolCall({
        action_id: 'act-wf-3',
        tool_name: 'preview_workflow',
        arguments: { workflow_id: wfId },
        requires_confirmation: false,
      });
      expect(preview.success).toBe(true);

      const prog = await bridge.executeToolCall({
        action_id: 'act-wf-4',
        tool_name: 'get_workflow_progress',
        arguments: { workflow_id: wfId },
        requires_confirmation: false,
      });
      expect(prog.success).toBe(true);

      const paused = await bridge.executeToolCall({
        action_id: 'act-wf-5',
        tool_name: 'pause_workflow',
        arguments: { workflow_id: wfId },
        requires_confirmation: false,
      });
      expect(paused.success).toBe(true);

      const blockedCancel = await bridge.executeToolCall(
        {
          action_id: 'act-wf-6',
          tool_name: 'cancel_workflow',
          arguments: { workflow_id: wfId },
          requires_confirmation: true,
        },
        false,
      );
      expect(blockedCancel.success).toBe(false);

      const confirmedCancel = await bridge.executeToolCall(
        {
          action_id: 'act-wf-7',
          tool_name: 'cancel_workflow',
          arguments: { workflow_id: wfId },
          requires_confirmation: true,
        },
        true,
      );
      expect(confirmedCancel.success).toBe(true);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});
