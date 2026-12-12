import { AppConfig } from '@/core/config';
import type {
  TaskPriority,
  WorkflowActionType,
  WorkflowDependencyRecord,
  WorkflowDomainCategory,
  WorkflowRecord,
  WorkflowStepRecord,
  WorkflowTemplateRecord,
} from '@/core/types';
import { authService } from '@/engines/auth/authService';
import { buildContextSnapshot } from '@/engines/cognitive/contextSnapshot';
import { memoryEngine } from '@/engines/memory/memoryEngine';
import { ExecutionPolicy } from './executionPolicy';
import { computeClientPlanHash, WorkflowValidator } from './workflowValidator';

interface BackendPlanStepDto {
  step_key: string;
  title: string;
  description?: string;
  action_type: WorkflowActionType;
  inputs?: Record<string, unknown>;
  depends_on?: string[];
  condition_if_step_succeeded?: string | null;
  timeout_ms?: number;
  max_retries?: number;
}

interface BackendPlanApiResponse {
  plan: {
    title: string;
    objective: string;
    category: WorkflowDomainCategory;
    priority: TaskPriority;
    deadline?: string | null;
    steps: BackendPlanStepDto[];
  };
  model: string;
  used_ai: boolean;
  planning_latency_ms: number;
}

export interface PlannedWorkflowResult {
  workflow: WorkflowRecord;
  usedAi: boolean;
  model: string;
  planningLatencyMs: number;
}

function inferOfflineCategory(objective: string): WorkflowDomainCategory {
  const lower = objective.toLowerCase();
  if (lower.includes('exam') || lower.includes('revision')) return 'exam_preparation';
  if (lower.includes('interview')) return 'interview_preparation';
  if (lower.includes('roadmap') || lower.includes('learn') || lower.includes('java')) {
    return 'learning_roadmap';
  }
  if (lower.includes('weekly review')) return 'weekly_review';
  if (lower.includes('morning') || lower.includes('evening') || lower.includes('routine')) {
    return 'personal_routine';
  }
  if (lower.includes('project')) return 'project_development';
  if (lower.includes('habit') || lower.includes('practice')) return 'habit_tracking';
  return 'daily_planning';
}

export class WorkflowPlanner {
  async planFromObjective(params: {
    userId: string;
    objective: string;
    preferredCategory?: WorkflowDomainCategory;
    priority?: TaskPriority;
  }): Promise<PlannedWorkflowResult> {
    const started = Date.now();
    const objective = params.objective.trim();
    const priority = params.priority ?? 'medium';

    try {
      const snapshot = await buildContextSnapshot();
      const session = await authService.getSession().catch(() => null);
      if (!session) {
        const localMem = await memoryEngine.getPromptContext(objective, 5).catch(() => '');
        if (localMem) snapshot.memory_context = localMem;
      }

      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (AppConfig.devAccessToken) headers['X-Luna-Token'] = AppConfig.devAccessToken;
      if (session?.accessToken) headers.Authorization = `Bearer ${session.accessToken}`;

      const { resolveBackendUrl } = await import('@/core/backendClient');
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), AppConfig.workflowRequestTimeoutMs);
      try {
        const response = await fetch(resolveBackendUrl('/api/v1/workflow/plan'), {
          method: 'POST',
          headers,
          body: JSON.stringify({
            objective,
            preferred_category: params.preferredCategory ?? null,
            priority,
            allow_fallback: true,
            context: snapshot,
          }),
          signal: controller.signal,
        });

        if (response.ok) {
          const data = (await response.json()) as BackendPlanApiResponse;
          const wf = this.materializeWorkflow({
            userId: params.userId,
            title: data.plan.title,
            objective: data.plan.objective,
            category: data.plan.category,
            priority: data.plan.priority,
            deadline: data.plan.deadline ?? null,
            steps: data.plan.steps.map((s) => ({
              stepKey: s.step_key,
              title: s.title,
              description: s.description ?? '',
              actionType: s.action_type,
              inputs: s.inputs ?? {},
              dependsOn: s.depends_on ?? [],
              conditionIfStepSucceeded: s.condition_if_step_succeeded ?? null,
              timeoutMs: s.timeout_ms ?? 15000,
              maxRetries: s.max_retries ?? 2,
            })),
          });
          WorkflowValidator.validateWorkflow(wf);
          return {
            workflow: wf,
            usedAi: data.used_ai,
            model: data.model,
            planningLatencyMs: data.planning_latency_ms || Date.now() - started,
          };
        }
      } finally {
        clearTimeout(timer);
      }
    } catch {
      // Offline / unreachable backend -> deterministic local workflow synthesis
    }

    const cat = params.preferredCategory ?? inferOfflineCategory(objective);
    const shortTitle = objective.length <= 60 ? objective : `${objective.slice(0, 57)}...`;
    const wf = this.materializeWorkflow({
      userId: params.userId,
      title: `Plan: ${shortTitle}`,
      objective,
      category: cat,
      priority,
      deadline: null,
      steps: [
        {
          stepKey: 's1',
          title: 'Recall relevant goals & preferences',
          description: 'Search saved personal context offline or online.',
          actionType: 'RETRIEVE_MEMORY',
          inputs: { query: objective.slice(0, 80), limit: 4 },
          dependsOn: [],
        },
        {
          stepKey: 's2',
          title: `Action step: ${shortTitle}`,
          description: `Execute primary task for "${objective}".`,
          actionType: 'CREATE_TASK',
          inputs: {
            title: shortTitle,
            category: cat.includes('exam') || cat.includes('learning') ? 'learning' : 'general',
            priority,
            estimated_minutes: 45,
          },
          dependsOn: ['s1'],
        },
        {
          stepKey: 's3',
          title: 'Check progress impact',
          description: 'Refresh analytics snapshot.',
          actionType: 'GET_DAILY_PROGRESS',
          inputs: {},
          dependsOn: ['s2'],
        },
      ],
    });
    WorkflowValidator.validateWorkflow(wf);
    return {
      workflow: wf,
      usedAi: false,
      model: 'offline_deterministic',
      planningLatencyMs: Date.now() - started,
    };
  }

  materializeFromTemplate(
    userId: string,
    template: WorkflowTemplateRecord,
    customObjective?: string,
  ): WorkflowRecord {
    const wf = this.materializeWorkflow({
      userId,
      title: template.title,
      objective: customObjective?.trim() || template.description,
      category: template.category,
      priority: 'medium',
      deadline: null,
      steps: template.steps.map((s) => ({
        stepKey: s.stepKey,
        title: s.title,
        description: s.description,
        actionType: s.actionType,
        inputs: s.inputs,
        dependsOn: s.dependsOn,
      })),
    });
    WorkflowValidator.validateWorkflow(wf);
    return wf;
  }

  materializeWorkflow(params: {
    userId: string;
    title: string;
    objective: string;
    category: WorkflowDomainCategory;
    priority: TaskPriority;
    deadline: string | null;
    steps: {
      stepKey: string;
      title: string;
      description?: string;
      actionType: WorkflowActionType;
      inputs: Record<string, unknown>;
      dependsOn: string[];
      conditionIfStepSucceeded?: string | null;
      timeoutMs?: number;
      maxRetries?: number;
    }[];
  }): WorkflowRecord {
    const now = new Date().toISOString();
    const wfId = `wf-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

    const stepIdByKey = new Map<string, string>();
    const steps: WorkflowStepRecord[] = params.steps.map((spec, idx) => {
      const stepId = `${wfId}-step-${idx + 1}`;
      stepIdByKey.set(spec.stepKey, stepId);
      return {
        id: stepId,
        workflowId: wfId,
        userId: params.userId,
        stepKey: spec.stepKey,
        stepOrder: idx,
        actionType: spec.actionType,
        title: spec.title,
        description: spec.description ?? '',
        inputJson: spec.inputs,
        outputJson: null,
        status: 'PENDING',
        conditionIfStepSucceeded: spec.conditionIfStepSucceeded ?? null,
        idempotencyKey: `${wfId}:${spec.stepKey}:exec`,
        requiresConfirmation: spec.actionType === 'REQUEST_USER_APPROVAL',
        retryCount: 0,
        maxRetries: spec.maxRetries ?? 2,
        timeoutMs: spec.timeoutMs ?? 15000,
        errorMessage: null,
        startedAt: null,
        completedAt: null,
        updatedAt: now,
      };
    });

    const dependencies: WorkflowDependencyRecord[] = [];
    params.steps.forEach((spec) => {
      const targetStepId = stepIdByKey.get(spec.stepKey);
      if (!targetStepId) return;
      for (const depKey of spec.dependsOn) {
        const depStepId = stepIdByKey.get(depKey);
        if (depStepId) {
          dependencies.push({
            id: `wfdep-${wfId}-${spec.stepKey}-${depKey}`,
            workflowId: wfId,
            userId: params.userId,
            stepId: targetStepId,
            dependsOnStepId: depStepId,
          });
        }
      }
    });

    const policy = ExecutionPolicy.evaluateApproval({
      title: params.title,
      category: params.category,
      steps,
    });
    const hash = computeClientPlanHash({
      title: params.title,
      objective: params.objective,
      category: params.category,
      priority: params.priority,
      deadline: params.deadline,
      steps,
    });

    return {
      id: wfId,
      userId: params.userId,
      title: params.title,
      objective: params.objective,
      category: params.category,
      priority: params.priority,
      status: policy.requiresApproval ? 'AWAITING_APPROVAL' : 'READY',
      planVersionHash: hash,
      approvedVersionHash: null,
      requiresApproval: policy.requiresApproval,
      approvalReasons: policy.reasons,
      previewSummary: policy.previewSummary,
      deadline: params.deadline,
      progressPercent: 0,
      currentStepId: null,
      failureReason: null,
      steps,
      dependencies,
      createdAt: now,
      updatedAt: now,
      startedAt: null,
      completedAt: null,
    };
  }
}
