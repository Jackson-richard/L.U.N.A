import { isOverdueDeadline, isSameLocalDay } from '@/core/dateTime';
import type {
  MemoryCategory,
  TaskCategory,
  TaskItem,
  TaskPriority,
  TaskRecurrenceRule,
  WorkflowDomainCategory,
  WorkflowRecord,
  WorkflowStatus,
} from '@/core/types';
import { memoryEngine, type IMemoryEngine } from '@/engines/memory/memoryEngine';
import { taskEngine, type ITaskEngine } from '@/engines/task/taskEngine';
import { workflowEngine, type IWorkflowEngine } from '@/engines/workflow/workflowEngine';

export interface PendingToolCall {
  action_id: string;
  tool_name: string;
  arguments: Record<string, unknown>;
  requires_confirmation: boolean;
  confirmation_reason?: string | null;
  confirmation_summary?: string | null;
}

export interface ClientToolResult {
  action_id: string;
  tool_name: string;
  success: boolean;
  data?: Record<string, unknown> | unknown[] | null;
  error?: string | null;
  user_confirmed: boolean;
}

function summarizeTask(task: TaskItem) {
  return {
    id: task.id,
    title: task.title,
    category: task.category,
    priority: task.priority,
    status: task.status,
    deadline: task.deadline,
    estimated_minutes: task.estimatedMinutes,
    recurrence_rule: task.recurrenceRule,
    reminder_at: task.reminderAt,
  };
}

export class ClientToolBridge {
  private readonly executedActionIds = new Set<string>();

  constructor(
    private readonly engine: ITaskEngine = taskEngine,
    private readonly memory: IMemoryEngine = memoryEngine,
    private readonly workflow: IWorkflowEngine = workflowEngine,
  ) {}

  private async resolveWorkflowTarget(
    args: Record<string, unknown>,
  ): Promise<{ wf?: WorkflowRecord; error?: string }> {
    const wfId = typeof args.workflow_id === 'string' ? args.workflow_id.trim() : '';
    const wfTitle = typeof args.workflow_title === 'string' ? args.workflow_title.trim() : '';
    if (wfId) {
      const found = await this.workflow.getWorkflow(wfId);
      return found ? { wf: found } : { error: `No workflow found with id "${wfId}".` };
    }
    if (wfTitle) {
      const all = await this.workflow.listWorkflows();
      const needle = wfTitle.toLowerCase();
      const match =
        all.find((w) => w.title.toLowerCase() === needle) ??
        all.find((w) => w.title.toLowerCase().includes(needle));
      return match ? { wf: match } : { error: `No workflow matching "${wfTitle}".` };
    }
    const all = await this.workflow.listWorkflows();
    return all[0] ? { wf: all[0] } : { error: 'No workflows exist yet.' };
  }

  private async resolveTaskTarget(
    args: Record<string, unknown>,
  ): Promise<{ task?: TaskItem; error?: string; ambiguousMatches?: string[] }> {
    const taskId = typeof args.task_id === 'string' ? args.task_id.trim() : '';
    const taskTitle = typeof args.task_title === 'string' ? args.task_title.trim() : '';

    if (taskId) {
      const byId = await this.engine.getTaskById(taskId);
      if (!byId) {
        return { error: `No task found with id "${taskId}".` };
      }
      return { task: byId };
    }

    if (!taskTitle) {
      return { error: 'Either task_id or task_title is required.' };
    }

    const all = await this.engine.listTasks('all', 'smart');
    const needle = taskTitle.toLowerCase();
    const exact = all.filter((t) => t.title.trim().toLowerCase() === needle);
    if (exact.length === 1) {
      return { task: exact[0] };
    }
    if (exact.length > 1) {
      return {
        error: `Multiple tasks match "${taskTitle}". Ask the user which one to target.`,
        ambiguousMatches: exact.map((t) => `${t.title} (${t.id})`),
      };
    }

    const partial = all.filter((t) => t.title.trim().toLowerCase().includes(needle));
    if (partial.length === 1) {
      return { task: partial[0] };
    }
    if (partial.length > 1) {
      return {
        error: `Ambiguous task name "${taskTitle}" matched ${partial.length} tasks.`,
        ambiguousMatches: partial.slice(0, 5).map((t) => `${t.title} (${t.id})`),
      };
    }

    return { error: `No task matching "${taskTitle}" was found in local SQLite.` };
  }

  async executeToolCall(
    call: PendingToolCall,
    userConfirmed: boolean = false,
  ): Promise<ClientToolResult> {
    if (this.executedActionIds.has(call.action_id)) {
      return {
        action_id: call.action_id,
        tool_name: call.tool_name,
        success: false,
        error: `Duplicate action_id "${call.action_id}" blocked.`,
        user_confirmed: userConfirmed,
      };
    }

    if (call.requires_confirmation && !userConfirmed) {
      return {
        action_id: call.action_id,
        tool_name: call.tool_name,
        success: false,
        error: 'Action requires explicit user confirmation and was not authorized.',
        user_confirmed: false,
      };
    }

    this.executedActionIds.add(call.action_id);
    const args = call.arguments;
    const now = new Date();

    try {
      switch (call.tool_name) {
        case 'create_task': {
          const title = String(args.title ?? '').trim();
          const created = await this.engine.createTask({
            title,
            notes: typeof args.notes === 'string' ? args.notes : null,
            category: (args.category as TaskCategory | undefined) ?? 'general',
            priority: (args.priority as TaskPriority | undefined) ?? 'medium',
            deadline: typeof args.deadline === 'string' ? args.deadline : null,
            estimatedMinutes:
              typeof args.estimated_minutes === 'number' ? args.estimated_minutes : null,
            recurrenceRule: (args.recurrence_rule as TaskRecurrenceRule | undefined) ?? 'none',
            reminderAt: typeof args.reminder_at === 'string' ? args.reminder_at : null,
            subtasks: Array.isArray(args.subtasks)
              ? args.subtasks.filter((s): s is string => typeof s === 'string')
              : undefined,
          });
          return {
            action_id: call.action_id,
            tool_name: call.tool_name,
            success: true,
            data: { task: summarizeTask(created) },
            user_confirmed: userConfirmed,
          };
        }

        case 'update_task': {
          const resolved = await this.resolveTaskTarget(args);
          if (!resolved.task) {
            return {
              action_id: call.action_id,
              tool_name: call.tool_name,
              success: false,
              data: resolved.ambiguousMatches ? { matches: resolved.ambiguousMatches } : null,
              error: resolved.error,
              user_confirmed: userConfirmed,
            };
          }
          const updated = await this.engine.updateTask(resolved.task.id, {
            title: typeof args.title === 'string' ? args.title : undefined,
            notes: typeof args.notes === 'string' ? args.notes : undefined,
            category: args.category as TaskCategory | undefined,
            priority: args.priority as TaskPriority | undefined,
            deadline: typeof args.deadline === 'string' ? args.deadline : undefined,
            estimatedMinutes:
              typeof args.estimated_minutes === 'number' ? args.estimated_minutes : undefined,
            recurrenceRule: args.recurrence_rule as TaskRecurrenceRule | undefined,
            reminderAt: typeof args.reminder_at === 'string' ? args.reminder_at : undefined,
          });
          return {
            action_id: call.action_id,
            tool_name: call.tool_name,
            success: Boolean(updated),
            data: updated ? { task: summarizeTask(updated) } : null,
            error: updated ? null : 'Failed to update task.',
            user_confirmed: userConfirmed,
          };
        }

        case 'complete_task': {
          const resolved = await this.resolveTaskTarget(args);
          if (!resolved.task) {
            return {
              action_id: call.action_id,
              tool_name: call.tool_name,
              success: false,
              data: resolved.ambiguousMatches ? { matches: resolved.ambiguousMatches } : null,
              error: resolved.error,
              user_confirmed: userConfirmed,
            };
          }
          if (resolved.task.status === 'completed') {
            return {
              action_id: call.action_id,
              tool_name: call.tool_name,
              success: true,
              data: { task: summarizeTask(resolved.task), already_completed: true },
              user_confirmed: userConfirmed,
            };
          }
          const completed = await this.engine.toggleTaskCompletion(resolved.task.id, now);
          return {
            action_id: call.action_id,
            tool_name: call.tool_name,
            success: Boolean(completed),
            data: completed ? { task: summarizeTask(completed) } : null,
            user_confirmed: userConfirmed,
          };
        }

        case 'reopen_task': {
          const resolved = await this.resolveTaskTarget(args);
          if (!resolved.task) {
            return {
              action_id: call.action_id,
              tool_name: call.tool_name,
              success: false,
              data: resolved.ambiguousMatches ? { matches: resolved.ambiguousMatches } : null,
              error: resolved.error,
              user_confirmed: userConfirmed,
            };
          }
          const reopened = await this.engine.reopenTask(resolved.task.id, now);
          return {
            action_id: call.action_id,
            tool_name: call.tool_name,
            success: Boolean(reopened),
            data: reopened ? { task: summarizeTask(reopened) } : null,
            user_confirmed: userConfirmed,
          };
        }

        case 'delete_task': {
          const resolved = await this.resolveTaskTarget(args);
          if (!resolved.task) {
            return {
              action_id: call.action_id,
              tool_name: call.tool_name,
              success: false,
              data: resolved.ambiguousMatches ? { matches: resolved.ambiguousMatches } : null,
              error: resolved.error,
              user_confirmed: userConfirmed,
            };
          }
          const deleted = await this.engine.deleteTask(resolved.task.id);
          return {
            action_id: call.action_id,
            tool_name: call.tool_name,
            success: deleted,
            data: { deleted_task_id: resolved.task.id, deleted_title: resolved.task.title },
            error: deleted ? null : 'Task could not be deleted.',
            user_confirmed: userConfirmed,
          };
        }

        case 'get_today_tasks': {
          const all = await this.engine.listTasks('all', 'smart', now);
          const today = all.filter(
            (t) =>
              (t.deadline && isSameLocalDay(t.deadline, now)) ||
              (t.completedAt && isSameLocalDay(t.completedAt, now)),
          );
          return {
            action_id: call.action_id,
            tool_name: call.tool_name,
            success: true,
            data: { tasks: today.map(summarizeTask) },
            user_confirmed: userConfirmed,
          };
        }

        case 'get_pending_tasks': {
          let pending = await this.engine.listTasks('pending', 'smart', now);
          if (typeof args.category === 'string') {
            pending = pending.filter((t) => t.category === args.category);
          }
          if (typeof args.priority === 'string') {
            pending = pending.filter((t) => t.priority === args.priority);
          }
          return {
            action_id: call.action_id,
            tool_name: call.tool_name,
            success: true,
            data: { tasks: pending.slice(0, 20).map(summarizeTask) },
            user_confirmed: userConfirmed,
          };
        }

        case 'get_overdue_tasks': {
          const overdue = await this.engine.listTasks('overdue', 'smart', now);
          return {
            action_id: call.action_id,
            tool_name: call.tool_name,
            success: true,
            data: { tasks: overdue.map(summarizeTask) },
            user_confirmed: userConfirmed,
          };
        }

        case 'get_upcoming_deadlines': {
          const withinHours = typeof args.within_hours === 'number' ? args.within_hours : 48;
          const cutoffMs = now.getTime() + withinHours * 60 * 60 * 1000;
          const pending = await this.engine.listTasks('pending', 'deadline', now);
          const upcoming = pending.filter((t) => {
            if (!t.deadline || isOverdueDeadline(t.deadline, t.status, now)) return false;
            const ts = new Date(t.deadline).getTime();
            return !Number.isNaN(ts) && ts <= cutoffMs;
          });
          return {
            action_id: call.action_id,
            tool_name: call.tool_name,
            success: true,
            data: { within_hours: withinHours, tasks: upcoming.map(summarizeTask) },
            user_confirmed: userConfirmed,
          };
        }

        case 'get_daily_progress': {
          const analytics = await this.engine.getAnalyticsSummary(now);
          return {
            action_id: call.action_id,
            tool_name: call.tool_name,
            success: true,
            data: { daily: analytics.daily, weekly: analytics.weekly },
            user_confirmed: userConfirmed,
          };
        }

        case 'schedule_reminder': {
          const resolved = await this.resolveTaskTarget(args);
          if (!resolved.task) {
            return {
              action_id: call.action_id,
              tool_name: call.tool_name,
              success: false,
              data: resolved.ambiguousMatches ? { matches: resolved.ambiguousMatches } : null,
              error: resolved.error,
              user_confirmed: userConfirmed,
            };
          }
          const reminderAt = String(args.reminder_at ?? '');
          const updated = await this.engine.updateTask(resolved.task.id, { reminderAt });
          return {
            action_id: call.action_id,
            tool_name: call.tool_name,
            success: Boolean(updated),
            data: updated ? { task: summarizeTask(updated) } : null,
            error: updated ? null : 'Failed to schedule reminder.',
            user_confirmed: userConfirmed,
          };
        }

        case 'snooze_reminder': {
          const resolved = await this.resolveTaskTarget(args);
          if (!resolved.task) {
            return {
              action_id: call.action_id,
              tool_name: call.tool_name,
              success: false,
              data: resolved.ambiguousMatches ? { matches: resolved.ambiguousMatches } : null,
              error: resolved.error,
              user_confirmed: userConfirmed,
            };
          }
          const minutes = typeof args.minutes === 'number' ? args.minutes : 15;
          const snoozed = await this.engine.snoozeTaskReminder(resolved.task.id, minutes, now);
          return {
            action_id: call.action_id,
            tool_name: call.tool_name,
            success: Boolean(snoozed),
            data: snoozed ? { task: summarizeTask(snoozed), snoozed_minutes: minutes } : null,
            error: snoozed ? null : 'Could not snooze reminder for this task.',
            user_confirmed: userConfirmed,
          };
        }

        case 'recommend_next_task': {
          const prioritized = await this.engine.getPrioritizedTasks(now);
          const availableMinutes =
            typeof args.available_minutes === 'number' ? args.available_minutes : null;
          const candidates = availableMinutes
            ? prioritized.filter(
                (p) => !p.task.estimatedMinutes || p.task.estimatedMinutes <= availableMinutes,
              )
            : prioritized;
          const top = candidates[0] ?? prioritized[0] ?? null;
          return {
            action_id: call.action_id,
            tool_name: call.tool_name,
            success: true,
            data: {
              recommendation: top
                ? {
                    task: summarizeTask(top.task),
                    score: top.score,
                    reason: top.reason,
                    is_overdue: top.isOverdue,
                  }
                : null,
            },
            user_confirmed: userConfirmed,
          };
        }

        case 'reschedule_task': {
          const resolved = await this.resolveTaskTarget(args);
          if (!resolved.task) {
            return {
              action_id: call.action_id,
              tool_name: call.tool_name,
              success: false,
              data: resolved.ambiguousMatches ? { matches: resolved.ambiguousMatches } : null,
              error: resolved.error,
              user_confirmed: userConfirmed,
            };
          }
          const newDeadline = String(args.new_deadline ?? '');
          const newReminderAt =
            typeof args.new_reminder_at === 'string' ? args.new_reminder_at : undefined;
          const rescheduled = await this.engine.rescheduleTask(
            resolved.task.id,
            newDeadline,
            newReminderAt,
          );
          return {
            action_id: call.action_id,
            tool_name: call.tool_name,
            success: Boolean(rescheduled),
            data: rescheduled ? { task: summarizeTask(rescheduled) } : null,
            error: rescheduled ? null : 'Failed to reschedule task.',
            user_confirmed: userConfirmed,
          };
        }

        case 'remember_information': {
          const content = String(args.content ?? '').trim();
          const saved = await this.memory.remember({
            content,
            category: args.category as MemoryCategory | undefined,
            title: typeof args.title === 'string' ? args.title : undefined,
            tags: Array.isArray(args.tags)
              ? args.tags.filter((t): t is string => typeof t === 'string')
              : undefined,
            pinned: typeof args.pinned === 'boolean' ? args.pinned : undefined,
            importance: typeof args.importance === 'number' ? args.importance : undefined,
            sourceType: 'explicit',
            explicitConfirmed: userConfirmed,
          });
          return {
            action_id: call.action_id,
            tool_name: call.tool_name,
            success: true,
            data: {
              action: saved.action,
              synced_to_cloud: saved.synced,
              memory: {
                id: saved.item.id,
                category: saved.item.category,
                title: saved.item.title,
                content: saved.item.content,
                pinned: saved.item.pinned,
              },
            },
            user_confirmed: userConfirmed,
          };
        }

        case 'recall_memory': {
          const query = String(args.query ?? '').trim();
          const category = args.category as MemoryCategory | undefined;
          const limit = typeof args.limit === 'number' ? args.limit : 5;
          const res = await this.memory.search(query, category ? [category] : undefined, limit);
          return {
            action_id: call.action_id,
            tool_name: call.tool_name,
            success: true,
            data: {
              used_vector_search: res.usedVectorSearch,
              memories: res.results.map((r) => ({
                id: r.memory.id,
                category: r.memory.category,
                title: r.memory.title,
                content: r.memory.content,
                similarity: r.similarity,
                pinned: r.memory.pinned,
              })),
            },
            user_confirmed: userConfirmed,
          };
        }

        case 'search_memories': {
          const query = String(args.query ?? '').trim();
          const categories = Array.isArray(args.categories)
            ? (args.categories as MemoryCategory[])
            : undefined;
          const limit = typeof args.limit === 'number' ? args.limit : 8;
          const res = await this.memory.search(query, categories, limit);
          return {
            action_id: call.action_id,
            tool_name: call.tool_name,
            success: true,
            data: {
              used_vector_search: res.usedVectorSearch,
              memories: res.results.map((r) => ({
                id: r.memory.id,
                category: r.memory.category,
                title: r.memory.title,
                content: r.memory.content,
                similarity: r.similarity,
                pinned: r.memory.pinned,
              })),
            },
            user_confirmed: userConfirmed,
          };
        }

        case 'update_memory': {
          let targetId = typeof args.memory_id === 'string' ? args.memory_id.trim() : '';
          const query = typeof args.target_query === 'string' ? args.target_query.trim() : '';
          if (!targetId && query) {
            const hits = await this.memory.search(query, undefined, 3);
            if (hits.results.length === 0) {
              return {
                action_id: call.action_id,
                tool_name: call.tool_name,
                success: false,
                error: `No memory found matching "${query}".`,
                user_confirmed: userConfirmed,
              };
            }
            targetId = hits.results[0].memory.id;
          }
          const updated = await this.memory.updateMemory(targetId, {
            title: typeof args.title === 'string' ? args.title : undefined,
            content: typeof args.content === 'string' ? args.content : undefined,
            category: args.category as MemoryCategory | undefined,
            pinned: typeof args.pinned === 'boolean' ? args.pinned : undefined,
            importance: typeof args.importance === 'number' ? args.importance : undefined,
          });
          return {
            action_id: call.action_id,
            tool_name: call.tool_name,
            success: Boolean(updated),
            data: updated
              ? {
                  memory: {
                    id: updated.id,
                    category: updated.category,
                    title: updated.title,
                    content: updated.content,
                    pinned: updated.pinned,
                  },
                }
              : null,
            error: updated ? null : 'Memory not found.',
            user_confirmed: userConfirmed,
          };
        }

        case 'forget_memory': {
          if (args.delete_all === true) {
            const count = await this.memory.deleteAllMemories(userConfirmed);
            return {
              action_id: call.action_id,
              tool_name: call.tool_name,
              success: true,
              data: { deleted_count: count },
              user_confirmed: userConfirmed,
            };
          }
          let targetId = typeof args.memory_id === 'string' ? args.memory_id.trim() : '';
          const query = typeof args.target_query === 'string' ? args.target_query.trim() : '';
          if (!targetId && query) {
            const hits = await this.memory.search(query, undefined, 3);
            if (hits.results.length === 0) {
              return {
                action_id: call.action_id,
                tool_name: call.tool_name,
                success: false,
                error: `No memory found matching "${query}".`,
                user_confirmed: userConfirmed,
              };
            }
            targetId = hits.results[0].memory.id;
          }
          const ok = await this.memory.forgetMemory(targetId);
          return {
            action_id: call.action_id,
            tool_name: call.tool_name,
            success: ok,
            data: ok ? { forgotten_id: targetId } : null,
            error: ok ? null : 'Memory could not be deleted or was not found.',
            user_confirmed: userConfirmed,
          };
        }

        case 'list_memories': {
          const items = await this.memory.listMemories({
            category: (args.category as MemoryCategory | undefined) ?? null,
            pinnedOnly: Boolean(args.pinned_only),
            status: 'active',
          });
          const limit = typeof args.limit === 'number' ? args.limit : 15;
          return {
            action_id: call.action_id,
            tool_name: call.tool_name,
            success: true,
            data: {
              count: items.length,
              memories: items.slice(0, limit).map((m) => ({
                id: m.id,
                category: m.category,
                title: m.title,
                content: m.content,
                pinned: m.pinned,
              })),
            },
            user_confirmed: userConfirmed,
          };
        }

        case 'create_workflow': {
          const objective = String(args.objective ?? '').trim();
          const planned = await this.workflow.createWorkflow({
            objective,
            preferredCategory: args.category as WorkflowDomainCategory | undefined,
            priority: (args.priority as TaskPriority | undefined) ?? 'medium',
            autoStart: Boolean(args.auto_start),
          });
          return {
            action_id: call.action_id,
            tool_name: call.tool_name,
            success: true,
            data: {
              used_ai: planned.usedAi,
              model: planned.model,
              workflow: {
                id: planned.workflow.id,
                title: planned.workflow.title,
                status: planned.workflow.status,
                requires_approval: planned.workflow.requiresApproval,
                preview_summary: planned.workflow.previewSummary,
                step_count: planned.workflow.steps.length,
              },
            },
            user_confirmed: userConfirmed,
          };
        }

        case 'preview_workflow': {
          const resolved = await this.resolveWorkflowTarget(args);
          if (!resolved.wf) {
            return {
              action_id: call.action_id,
              tool_name: call.tool_name,
              success: false,
              error: resolved.error,
              user_confirmed: userConfirmed,
            };
          }
          return {
            action_id: call.action_id,
            tool_name: call.tool_name,
            success: true,
            data: {
              id: resolved.wf.id,
              title: resolved.wf.title,
              status: resolved.wf.status,
              preview_summary: resolved.wf.previewSummary,
              requires_approval: resolved.wf.requiresApproval,
              approval_reasons: resolved.wf.approvalReasons,
              steps: resolved.wf.steps.map((s) => ({
                step_key: s.stepKey,
                title: s.title,
                action_type: s.actionType,
                status: s.status,
              })),
            },
            user_confirmed: userConfirmed,
          };
        }

        case 'approve_workflow': {
          const resolved = await this.resolveWorkflowTarget(args);
          if (!resolved.wf) {
            return {
              action_id: call.action_id,
              tool_name: call.tool_name,
              success: false,
              error: resolved.error,
              user_confirmed: userConfirmed,
            };
          }
          const decision = args.decision === 'reject' ? 'reject' : 'approve';
          const updated = await this.workflow.approveWorkflow(resolved.wf.id, decision);
          return {
            action_id: call.action_id,
            tool_name: call.tool_name,
            success: Boolean(updated),
            data: updated ? { id: updated.id, title: updated.title, status: updated.status } : null,
            user_confirmed: userConfirmed,
          };
        }

        case 'start_workflow': {
          const resolved = await this.resolveWorkflowTarget(args);
          if (!resolved.wf) {
            return {
              action_id: call.action_id,
              tool_name: call.tool_name,
              success: false,
              error: resolved.error,
              user_confirmed: userConfirmed,
            };
          }
          const executed = await this.workflow.startWorkflow(resolved.wf.id);
          return {
            action_id: call.action_id,
            tool_name: call.tool_name,
            success: Boolean(executed),
            data: executed
              ? {
                  id: executed.id,
                  title: executed.title,
                  status: executed.status,
                  progress_percent: executed.progressPercent,
                }
              : null,
            user_confirmed: userConfirmed,
          };
        }

        case 'pause_workflow': {
          const resolved = await this.resolveWorkflowTarget(args);
          if (!resolved.wf) {
            return {
              action_id: call.action_id,
              tool_name: call.tool_name,
              success: false,
              error: resolved.error,
              user_confirmed: userConfirmed,
            };
          }
          const paused = await this.workflow.pauseWorkflow(resolved.wf.id);
          return {
            action_id: call.action_id,
            tool_name: call.tool_name,
            success: Boolean(paused),
            data: paused ? { id: paused.id, title: paused.title, status: paused.status } : null,
            user_confirmed: userConfirmed,
          };
        }

        case 'resume_workflow': {
          const resolved = await this.resolveWorkflowTarget(args);
          if (!resolved.wf) {
            return {
              action_id: call.action_id,
              tool_name: call.tool_name,
              success: false,
              error: resolved.error,
              user_confirmed: userConfirmed,
            };
          }
          const resumed = await this.workflow.resumeWorkflow(resolved.wf.id);
          return {
            action_id: call.action_id,
            tool_name: call.tool_name,
            success: Boolean(resumed),
            data: resumed
              ? {
                  id: resumed.id,
                  title: resumed.title,
                  status: resumed.status,
                  progress_percent: resumed.progressPercent,
                }
              : null,
            user_confirmed: userConfirmed,
          };
        }

        case 'cancel_workflow': {
          const resolved = await this.resolveWorkflowTarget(args);
          if (!resolved.wf) {
            return {
              action_id: call.action_id,
              tool_name: call.tool_name,
              success: false,
              error: resolved.error,
              user_confirmed: userConfirmed,
            };
          }
          const cancelled = await this.workflow.cancelWorkflow(resolved.wf.id);
          return {
            action_id: call.action_id,
            tool_name: call.tool_name,
            success: Boolean(cancelled),
            data: cancelled
              ? { id: cancelled.id, title: cancelled.title, status: cancelled.status }
              : null,
            user_confirmed: userConfirmed,
          };
        }

        case 'get_workflow_progress': {
          const resolved = await this.resolveWorkflowTarget(args);
          if (!resolved.wf) {
            return {
              action_id: call.action_id,
              tool_name: call.tool_name,
              success: false,
              error: resolved.error,
              user_confirmed: userConfirmed,
            };
          }
          const prog = await this.workflow.getWorkflowProgress(resolved.wf.id);
          return {
            action_id: call.action_id,
            tool_name: call.tool_name,
            success: Boolean(prog),
            data: prog as unknown as Record<string, unknown>,
            user_confirmed: userConfirmed,
          };
        }

        case 'list_workflows': {
          const all = await this.workflow.listWorkflows(args.status as WorkflowStatus | undefined);
          const limit = typeof args.limit === 'number' ? args.limit : 10;
          return {
            action_id: call.action_id,
            tool_name: call.tool_name,
            success: true,
            data: {
              count: all.length,
              workflows: all.slice(0, limit).map((w) => ({
                id: w.id,
                title: w.title,
                status: w.status,
                progress_percent: w.progressPercent,
                step_count: w.steps.length,
              })),
            },
            user_confirmed: userConfirmed,
          };
        }

        case 'suggest_workflow_adjustment': {
          const recs = await this.workflow.getProactiveRecommendations();
          return {
            action_id: call.action_id,
            tool_name: call.tool_name,
            success: true,
            data: { recommendations: recs },
            user_confirmed: userConfirmed,
          };
        }

        default:
          return {
            action_id: call.action_id,
            tool_name: call.tool_name,
            success: false,
            error: `Unsupported client tool "${call.tool_name}".`,
            user_confirmed: userConfirmed,
          };
      }
    } catch (err) {
      return {
        action_id: call.action_id,
        tool_name: call.tool_name,
        success: false,
        error: err instanceof Error ? err.message : 'Tool execution error.',
        user_confirmed: userConfirmed,
      };
    }
  }
}

export const clientToolBridge = new ClientToolBridge();
