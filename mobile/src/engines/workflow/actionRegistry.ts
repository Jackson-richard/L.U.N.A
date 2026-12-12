import * as Notifications from 'expo-notifications';

import type {
  TaskCategory,
  TaskPriority,
  WorkflowActionType,
  WorkflowStepRecord,
} from '@/core/types';
import { memoryEngine, type IMemoryEngine } from '@/engines/memory/memoryEngine';
import { preferencesRepository } from '@/engines/preferences/preferencesRepository';
import { BriefingGenerator } from '@/engines/proactive/briefingGenerator';
import { computeTaskAnalytics } from '@/engines/task/analytics';
import { taskEngine, type ITaskEngine } from '@/engines/task/taskEngine';
import { voiceEngine, type IVoiceEngine } from '@/engines/voice/voiceEngine';

export interface ActionExecutionContext {
  step: WorkflowStepRecord;
  stepOutputsByKey: Map<string, Record<string, unknown>>;
  userId: string;
}

export interface ActionDescriptor {
  actionType: WorkflowActionType;
  permissionScope: string;
  requiresConfirmation: boolean;
  retryPolicy: { maxRetries: number; baseDelayMs: number; timeoutMs: number };
  validateInput(inputs: Record<string, unknown>): void;
  execute(ctx: ActionExecutionContext, deps: ActionDependencies): Promise<Record<string, unknown>>;
}

export interface ActionDependencies {
  taskEngine: ITaskEngine;
  memoryEngine: IMemoryEngine;
  voiceEngine: IVoiceEngine;
}

const VALID_ACTIONS = new Set<WorkflowActionType>([
  'CREATE_TASK',
  'UPDATE_TASK',
  'COMPLETE_TASK',
  'CREATE_SUBTASK',
  'SCHEDULE_REMINDER',
  'CANCEL_REMINDER',
  'RESCHEDULE_TASK',
  'GET_PENDING_TASKS',
  'GET_DAILY_PROGRESS',
  'GENERATE_BRIEFING',
  'GENERATE_REVIEW',
  'RETRIEVE_MEMORY',
  'SPEAK_MESSAGE',
  'SEND_LOCAL_NOTIFICATION',
  'WAIT_UNTIL',
  'REQUEST_USER_APPROVAL',
]);

async function resolveTargetTaskId(
  inputs: Record<string, unknown>,
  ctx: ActionExecutionContext,
  engine: ITaskEngine,
): Promise<string> {
  if (typeof inputs.task_id === 'string' && inputs.task_id.trim()) {
    return inputs.task_id.trim();
  }
  if (typeof inputs.from_step_key === 'string' && inputs.from_step_key.trim()) {
    const prior = ctx.stepOutputsByKey.get(inputs.from_step_key.trim());
    if (prior && typeof prior.task_id === 'string') {
      return prior.task_id;
    }
  }
  if (typeof inputs.task_title === 'string' && inputs.task_title.trim()) {
    const needle = inputs.task_title.trim().toLowerCase();
    const list = await engine.listTasks('all', 'smart');
    const found = list.find((t) => t.title.toLowerCase().includes(needle));
    if (found) return found.id;
  }
  throw new Error('Could not resolve target task for workflow step.');
}

const REGISTRY: Record<WorkflowActionType, ActionDescriptor> = {
  CREATE_TASK: {
    actionType: 'CREATE_TASK',
    permissionScope: 'tasks:write',
    requiresConfirmation: false,
    retryPolicy: { maxRetries: 1, baseDelayMs: 300, timeoutMs: 10000 },
    validateInput(inputs) {
      if (typeof inputs.title !== 'string' || !inputs.title.trim()) {
        throw new Error('CREATE_TASK requires a non-empty string title.');
      }
    },
    async execute(ctx, deps) {
      const created = await deps.taskEngine.createTask({
        title: String(ctx.step.inputJson.title).trim(),
        notes: typeof ctx.step.inputJson.notes === 'string' ? ctx.step.inputJson.notes : null,
        category: (ctx.step.inputJson.category as TaskCategory | undefined) ?? 'general',
        priority: (ctx.step.inputJson.priority as TaskPriority | undefined) ?? 'medium',
        deadline:
          typeof ctx.step.inputJson.deadline === 'string' ? ctx.step.inputJson.deadline : null,
        estimatedMinutes:
          typeof ctx.step.inputJson.estimated_minutes === 'number'
            ? ctx.step.inputJson.estimated_minutes
            : null,
        reminderAt:
          typeof ctx.step.inputJson.reminder_at === 'string'
            ? ctx.step.inputJson.reminder_at
            : null,
      });
      return { task_id: created.id, title: created.title, status: created.status };
    },
  },

  UPDATE_TASK: {
    actionType: 'UPDATE_TASK',
    permissionScope: 'tasks:write',
    requiresConfirmation: false,
    retryPolicy: { maxRetries: 1, baseDelayMs: 300, timeoutMs: 10000 },
    validateInput(inputs) {
      if (!inputs.task_id && !inputs.task_title && !inputs.from_step_key) {
        throw new Error('UPDATE_TASK requires task_id, task_title, or from_step_key.');
      }
    },
    async execute(ctx, deps) {
      const taskId = await resolveTargetTaskId(ctx.step.inputJson, ctx, deps.taskEngine);
      const updated = await deps.taskEngine.updateTask(taskId, {
        title: typeof ctx.step.inputJson.title === 'string' ? ctx.step.inputJson.title : undefined,
        priority: ctx.step.inputJson.priority as TaskPriority | undefined,
        deadline:
          typeof ctx.step.inputJson.deadline === 'string'
            ? ctx.step.inputJson.deadline
            : undefined,
      });
      if (!updated) throw new Error(`Task ${taskId} could not be updated.`);
      return { task_id: updated.id, title: updated.title, updated_at: updated.updatedAt };
    },
  },

  COMPLETE_TASK: {
    actionType: 'COMPLETE_TASK',
    permissionScope: 'tasks:write',
    requiresConfirmation: false,
    retryPolicy: { maxRetries: 1, baseDelayMs: 250, timeoutMs: 8000 },
    validateInput(inputs) {
      if (!inputs.task_id && !inputs.task_title && !inputs.from_step_key) {
        throw new Error('COMPLETE_TASK requires task_id, task_title, or from_step_key.');
      }
    },
    async execute(ctx, deps) {
      const taskId = await resolveTargetTaskId(ctx.step.inputJson, ctx, deps.taskEngine);
      const existing = await deps.taskEngine.getTaskById(taskId);
      if (!existing) throw new Error(`Task ${taskId} not found.`);
      if (existing.status === 'completed') {
        return { task_id: existing.id, status: 'completed', already_completed: true };
      }
      const toggled = await deps.taskEngine.toggleTaskCompletion(taskId);
      if (!toggled || toggled.status !== 'completed') {
        throw new Error(`Failed to complete task ${taskId}.`);
      }
      return { task_id: toggled.id, status: toggled.status };
    },
  },

  CREATE_SUBTASK: {
    actionType: 'CREATE_SUBTASK',
    permissionScope: 'tasks:write',
    requiresConfirmation: false,
    retryPolicy: { maxRetries: 1, baseDelayMs: 250, timeoutMs: 8000 },
    validateInput(inputs) {
      if (typeof inputs.title !== 'string' || !inputs.title.trim()) {
        throw new Error('CREATE_SUBTASK requires a non-empty title.');
      }
      if (!inputs.task_id && !inputs.task_title && !inputs.from_step_key) {
        throw new Error('CREATE_SUBTASK requires task_id, task_title, or from_step_key.');
      }
    },
    async execute(ctx, deps) {
      const taskId = await resolveTargetTaskId(ctx.step.inputJson, ctx, deps.taskEngine);
      const added = await deps.taskEngine.addSubtask(taskId, String(ctx.step.inputJson.title));
      if (!added) throw new Error(`Unable to add subtask to ${taskId}.`);
      return { task_id: added.taskId, subtask_id: added.id, title: added.title };
    },
  },

  SCHEDULE_REMINDER: {
    actionType: 'SCHEDULE_REMINDER',
    permissionScope: 'reminders:write',
    requiresConfirmation: false,
    retryPolicy: { maxRetries: 1, baseDelayMs: 300, timeoutMs: 8000 },
    validateInput(inputs) {
      if (typeof inputs.reminder_at !== 'string' || !inputs.reminder_at.trim()) {
        throw new Error('SCHEDULE_REMINDER requires reminder_at.');
      }
    },
    async execute(ctx, deps) {
      const taskId = await resolveTargetTaskId(ctx.step.inputJson, ctx, deps.taskEngine);
      const reminderAt = String(ctx.step.inputJson.reminder_at);
      const updated = await deps.taskEngine.updateTask(taskId, { reminderAt });
      if (!updated) throw new Error(`Failed to schedule reminder for ${taskId}.`);
      return { task_id: updated.id, reminder_at: updated.reminderAt };
    },
  },

  CANCEL_REMINDER: {
    actionType: 'CANCEL_REMINDER',
    permissionScope: 'reminders:write',
    requiresConfirmation: false,
    retryPolicy: { maxRetries: 1, baseDelayMs: 250, timeoutMs: 8000 },
    validateInput(inputs) {
      if (!inputs.task_id && !inputs.task_title && !inputs.from_step_key) {
        throw new Error('CANCEL_REMINDER requires task_id, task_title, or from_step_key.');
      }
    },
    async execute(ctx, deps) {
      const taskId = await resolveTargetTaskId(ctx.step.inputJson, ctx, deps.taskEngine);
      const updated = await deps.taskEngine.cancelTaskReminder(taskId);
      if (!updated) throw new Error(`Failed to cancel reminder for ${taskId}.`);
      return { task_id: updated.id, cancelled: true };
    },
  },

  RESCHEDULE_TASK: {
    actionType: 'RESCHEDULE_TASK',
    permissionScope: 'tasks:write',
    requiresConfirmation: true,
    retryPolicy: { maxRetries: 1, baseDelayMs: 250, timeoutMs: 8000 },
    validateInput(inputs) {
      if (typeof inputs.new_deadline !== 'string' || !inputs.new_deadline.trim()) {
        throw new Error('RESCHEDULE_TASK requires new_deadline.');
      }
    },
    async execute(ctx, deps) {
      const taskId = await resolveTargetTaskId(ctx.step.inputJson, ctx, deps.taskEngine);
      const updated = await deps.taskEngine.rescheduleTask(
        taskId,
        String(ctx.step.inputJson.new_deadline),
        typeof ctx.step.inputJson.new_reminder_at === 'string'
          ? ctx.step.inputJson.new_reminder_at
          : undefined,
      );
      if (!updated) throw new Error(`Failed to reschedule task ${taskId}.`);
      return { task_id: updated.id, deadline: updated.deadline };
    },
  },

  GET_PENDING_TASKS: {
    actionType: 'GET_PENDING_TASKS',
    permissionScope: 'tasks:read',
    requiresConfirmation: false,
    retryPolicy: { maxRetries: 1, baseDelayMs: 200, timeoutMs: 6000 },
    validateInput() {},
    async execute(_ctx, deps) {
      const pending = await deps.taskEngine.listTasks('pending', 'smart');
      return {
        count: pending.length,
        titles: pending.slice(0, 8).map((t) => t.title),
      };
    },
  },

  GET_DAILY_PROGRESS: {
    actionType: 'GET_DAILY_PROGRESS',
    permissionScope: 'tasks:read',
    requiresConfirmation: false,
    retryPolicy: { maxRetries: 1, baseDelayMs: 200, timeoutMs: 6000 },
    validateInput() {},
    async execute(_ctx, deps) {
      const tasks = await deps.taskEngine.listTasks('all', 'smart');
      const analytics = computeTaskAnalytics(tasks);
      return {
        completed_today: analytics.daily.completedToday,
        pending_total: analytics.daily.pendingTotal,
        overdue_count: analytics.daily.overdueCount,
        completion_rate: analytics.daily.completionRate,
        weekly_completed_7d: analytics.weekly.totalCompleted7d,
      };
    },
  },

  GENERATE_BRIEFING: {
    actionType: 'GENERATE_BRIEFING',
    permissionScope: 'proactive:compose',
    requiresConfirmation: false,
    retryPolicy: { maxRetries: 1, baseDelayMs: 300, timeoutMs: 12000 },
    validateInput() {},
    async execute(_ctx, deps) {
      const [tasks, notifPrefs, proactivePrefs, voicePrefs] = await Promise.all([
        deps.taskEngine.listTasks('all', 'smart'),
        preferencesRepository.getNotificationPreferences(),
        preferencesRepository.getProactivePreferences(),
        preferencesRepository.getVoicePreferences(),
      ]);
      const analytics = computeTaskAnalytics(tasks);
      const now = new Date();
      const copy = new BriefingGenerator().buildLocalCopy(
        'DAILY_BRIEFING_DUE',
        {
          now,
          dayOfWeek: 'today',
          dateKey: now.toISOString().slice(0, 10),
          isForeground: true,
          isVoiceConversationActive: false,
          withinQuietHours: false,
          withinSleepSchedule: false,
          isLateNightActivity: false,
          tasks,
          prioritizedTasks: [],
          analytics,
          overdueTasks: [],
          approachingDeadlineTasks: [],
          unfinishedPriorDayTasks: [],
          highPriorityUnfinishedTasks: [],
          recentInteractionCount: 0,
          interventionsTodayCount: 0,
          notificationPreferences: notifPrefs,
          proactivePreferences: proactivePrefs,
          voicePreferences: voicePrefs,
        },
        null,
      );
      return { title: copy.title, message: copy.message };
    },
  },

  GENERATE_REVIEW: {
    actionType: 'GENERATE_REVIEW',
    permissionScope: 'proactive:compose',
    requiresConfirmation: false,
    retryPolicy: { maxRetries: 1, baseDelayMs: 300, timeoutMs: 12000 },
    validateInput() {},
    async execute(_ctx, deps) {
      const tasks = await deps.taskEngine.listTasks('all', 'smart');
      const analytics = computeTaskAnalytics(tasks);
      return {
        title: 'Productivity Review',
        message: `Completed ${analytics.daily.completedToday} today (${analytics.daily.completionRate}%), ${analytics.weekly.totalCompleted7d} over 7 days, with ${analytics.daily.pendingTotal} pending.`,
      };
    },
  },

  RETRIEVE_MEMORY: {
    actionType: 'RETRIEVE_MEMORY',
    permissionScope: 'memory:read',
    requiresConfirmation: false,
    retryPolicy: { maxRetries: 1, baseDelayMs: 300, timeoutMs: 10000 },
    validateInput(inputs) {
      if (typeof inputs.query !== 'string' || !inputs.query.trim()) {
        throw new Error('RETRIEVE_MEMORY requires a non-empty query.');
      }
    },
    async execute(ctx, deps) {
      const limit = typeof ctx.step.inputJson.limit === 'number' ? ctx.step.inputJson.limit : 5;
      const res = await deps.memoryEngine.search(String(ctx.step.inputJson.query), undefined, limit);
      return {
        match_count: res.results.length,
        used_vector: res.usedVectorSearch,
        snippets: res.results.map((r) => `[${r.memory.category}] ${r.memory.content}`),
      };
    },
  },

  SPEAK_MESSAGE: {
    actionType: 'SPEAK_MESSAGE',
    permissionScope: 'voice:speak',
    requiresConfirmation: false,
    retryPolicy: { maxRetries: 1, baseDelayMs: 400, timeoutMs: 15000 },
    validateInput(inputs) {
      if (typeof inputs.message !== 'string' || !inputs.message.trim()) {
        throw new Error('SPEAK_MESSAGE requires a non-empty message.');
      }
    },
    async execute(ctx, deps) {
      const voicePrefs = await preferencesRepository.getVoicePreferences();
      const message = String(ctx.step.inputJson.message).trim();
      if (!voicePrefs.voiceOutputEnabled) {
        return { spoken: false, reason: 'voice_output_disabled', message };
      }
      try {
        await deps.voiceEngine.speakText(message, voicePrefs);
        return { spoken: true, message };
      } catch {
        return { spoken: false, reason: 'voice_unavailable', message };
      }
    },
  },

  SEND_LOCAL_NOTIFICATION: {
    actionType: 'SEND_LOCAL_NOTIFICATION',
    permissionScope: 'notifications:send',
    requiresConfirmation: false,
    retryPolicy: { maxRetries: 1, baseDelayMs: 250, timeoutMs: 8000 },
    validateInput(inputs) {
      if (typeof inputs.message !== 'string' || !inputs.message.trim()) {
        throw new Error('SEND_LOCAL_NOTIFICATION requires a non-empty message.');
      }
    },
    async execute(ctx) {
      const title =
        typeof ctx.step.inputJson.title === 'string' && ctx.step.inputJson.title.trim()
          ? ctx.step.inputJson.title.trim()
          : 'L.U.N.A. Workflow';
      const body = String(ctx.step.inputJson.message).trim();
      const notificationId = await Notifications.scheduleNotificationAsync({
        content: { title, body, data: { workflowId: ctx.step.workflowId } },
        trigger: null,
      });
      return { notification_id: notificationId, title };
    },
  },

  WAIT_UNTIL: {
    actionType: 'WAIT_UNTIL',
    permissionScope: 'workflow:control',
    requiresConfirmation: false,
    retryPolicy: { maxRetries: 0, baseDelayMs: 100, timeoutMs: 10000 },
    validateInput(inputs) {
      if (!inputs.delay_minutes && !inputs.until_iso) {
        throw new Error('WAIT_UNTIL requires delay_minutes or until_iso.');
      }
    },
    async execute(ctx) {
      const untilIso =
        typeof ctx.step.inputJson.until_iso === 'string' ? ctx.step.inputJson.until_iso : null;
      const delayMinutes =
        typeof ctx.step.inputJson.delay_minutes === 'number'
          ? ctx.step.inputJson.delay_minutes
          : 0;
      const targetMs = untilIso
        ? new Date(untilIso).getTime()
        : Date.now() + delayMinutes * 60_000;
      if (Number.isFinite(targetMs) && targetMs > Date.now() + 2000) {
        return { waiting: true, resume_after: new Date(targetMs).toISOString() };
      }
      return { waiting: false, completed_wait: true };
    },
  },

  REQUEST_USER_APPROVAL: {
    actionType: 'REQUEST_USER_APPROVAL',
    permissionScope: 'workflow:control',
    requiresConfirmation: true,
    retryPolicy: { maxRetries: 0, baseDelayMs: 100, timeoutMs: 5000 },
    validateInput() {},
    async execute(ctx) {
      return {
        approved: true,
        summary: String(ctx.step.inputJson.summary ?? ctx.step.title),
      };
    },
  },
};

export class ActionRegistry {
  static isRegistered(actionType: string): actionType is WorkflowActionType {
    return VALID_ACTIONS.has(actionType as WorkflowActionType);
  }

  static listSupportedActions(): WorkflowActionType[] {
    return Array.from(VALID_ACTIONS);
  }

  static getDescriptor(actionType: WorkflowActionType): ActionDescriptor {
    const desc = REGISTRY[actionType];
    if (!desc) {
      throw new Error(`Action "${actionType}" is not registered in ActionRegistry.`);
    }
    return desc;
  }

  static validateInput(actionType: WorkflowActionType, inputs: Record<string, unknown>): void {
    ActionRegistry.getDescriptor(actionType).validateInput(inputs);
  }
}

export function getDefaultActionDependencies(): ActionDependencies {
  return {
    taskEngine,
    memoryEngine,
    voiceEngine,
  };
}
