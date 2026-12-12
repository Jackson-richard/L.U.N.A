import { buildBackendHeaders, resolveBackendUrl } from '@/core/backendClient';
import { formatDisplayDate, getTimeGreeting } from '@/core/dateTime';
import type {
  InterventionPriority,
  LunaEventType,
  ProactiveContextState,
  TaskItem,
} from '@/core/types';
import { authService } from '@/engines/auth/authService';
import { formatContextSnapshot } from '@/engines/cognitive/contextSnapshot';
import { memoryEngine } from '@/engines/memory/memoryEngine';

export interface GeneratedProactiveMessage {
  title: string;
  message: string;
  highlights: string[];
  usedAi: boolean;
  model: string | null;
}

function buildSnapshotDigest(
  eventType: LunaEventType,
  context: ProactiveContextState,
  focusTask?: TaskItem | null,
): string {
  const topIds = context.prioritizedTasks
    .slice(0, 3)
    .map((p) => `${p.task.id}:${p.task.status}:${p.task.deadline ?? ''}`)
    .join(',');
  return [
    eventType,
    context.dateKey,
    context.analytics.daily.completedToday,
    context.analytics.daily.pendingTotal,
    context.analytics.daily.overdueCount,
    focusTask?.id ?? 'none',
    topIds,
    context.proactivePreferences.languagePreference,
    context.proactivePreferences.personalityIntensity,
  ].join('|');
}

export class BriefingGenerator {
  private lastDigest = '';
  private lastAiReply: string | null = null;
  private lastAiModel: string | null = null;

  buildLocalCopy(
    eventType: LunaEventType,
    context: ProactiveContextState,
    focusTask?: TaskItem | null,
  ): GeneratedProactiveMessage {
    const topItem = focusTask
      ? context.prioritizedTasks.find((p) => p.task.id === focusTask.id) ?? {
          task: focusTask,
          score: 0,
          reason: `${focusTask.priority} priority`,
          isOverdue: false,
          isApproaching: false,
        }
      : context.prioritizedTasks[0];

    const greeting = getTimeGreeting(context.now);
    const dateLabel = formatDisplayDate(context.now);
    const lang = context.proactivePreferences.languagePreference;
    const tamilFlavor = lang === 'ta' || lang === 'tanglish';

    if (eventType === 'DAILY_BRIEFING_DUE') {
      const pendingToday = context.analytics.daily.dueTodayCount || context.analytics.daily.pendingTotal;
      const priorUnfinished = context.unfinishedPriorDayTasks.length;
      const deadlineCount = context.approachingDeadlineTasks.length;

      let message: string;
      if (pendingToday === 0 && context.analytics.daily.pendingTotal === 0) {
        message = tamilFlavor
          ? `${greeting}! ${dateLabel}. Indha naal ku pending tasks edhum illa. Puthu goal add pannalama?`
          : `${greeting}! Today (${dateLabel}) is completely open with zero pending tasks. Want to plan one focus block?`;
      } else {
        const firstPart = topItem
          ? `I'd start with "${topItem.task.title}".`
          : 'Pick your highest-impact task first.';
        const priorPart =
          priorUnfinished > 0
            ? ` You also have ${priorUnfinished} unfinished ${priorUnfinished === 1 ? 'task' : 'tasks'} carried over from earlier.`
            : '';
        message = tamilFlavor
          ? `${greeting}! ${dateLabel} — ungalukku ${context.analytics.daily.pendingTotal} pending tasks irukku. First "${topItem?.task.title ?? 'priority task'}" mudikkalama?`
          : `${greeting}! It's ${dateLabel} and you've got ${context.analytics.daily.pendingTotal} ${context.analytics.daily.pendingTotal === 1 ? 'thing' : 'things'} on your list. ${firstPart}${priorPart}`;
      }

      return {
        title: 'Morning Briefing',
        message,
        highlights: [
          `${context.analytics.daily.dueTodayCount} due today`,
          `${deadlineCount} deadline alert${deadlineCount === 1 ? '' : 's'}`,
          `${priorUnfinished} carried over`,
        ],
        usedAi: false,
        model: null,
      };
    }

    if (eventType === 'DAILY_REVIEW_DUE') {
      const { completedToday, pendingTotal, overdueCount, completionRate } = context.analytics.daily;
      const message =
        completedToday === 0 && pendingTotal === 0
          ? `Evening check-in for ${dateLabel}: your schedule stayed clear today. Ready whenever you want to line up tomorrow.`
          : overdueCount > 0
            ? `You finished ${completedToday} ${completedToday === 1 ? 'task' : 'tasks'} today (${completionRate}% rate), with ${pendingTotal} remaining and ${overdueCount} overdue. Want to move one of the overdue items to tomorrow?`
            : `Nice work today — ${completedToday} ${completedToday === 1 ? 'task' : 'tasks'} done (${completionRate}% completion rate), and ${pendingTotal} left for later.`;

      return {
        title: 'Evening Review',
        message,
        highlights: [
          `${completedToday} completed (${completionRate}%)`,
          `${pendingTotal} remaining`,
          `${overdueCount} overdue`,
        ],
        usedAi: false,
        model: null,
      };
    }

    if (eventType === 'DEADLINE_APPROACHING' && topItem) {
      return {
        title: 'Deadline Approaching',
        message: tamilFlavor
          ? `Hey, "${topItem.task.title}" deadline kitta varudhu. Adha ippo finish pannalama?`
          : `Hey, "${topItem.task.title}" is due soon. Want to focus on wrapping that up next?`,
        highlights: [topItem.reason, `${topItem.task.priority.toUpperCase()} priority`],
        usedAi: false,
        model: null,
      };
    }

    if (eventType === 'MULTIPLE_TASKS_OVERDUE') {
      const topTitle = context.overdueTasks[0]?.title ?? 'your top task';
      return {
        title: `${context.overdueTasks.length} Overdue Tasks`,
        message: `You have ${context.overdueTasks.length} overdue tasks right now. Want to clear "${topTitle}" first or reschedule the rest?`,
        highlights: [`${context.overdueTasks.length} overdue`, `Top: ${topTitle}`],
        usedAi: false,
        model: null,
      };
    }

    if (eventType === 'TASK_OVERDUE' && topItem) {
      return {
        title: 'Overdue Task Follow-Up',
        message: `"${topItem.task.title}" slipped past its deadline. Want to finish it now or move the deadline to a realistic slot?`,
        highlights: ['Overdue', topItem.task.priority.toUpperCase()],
        usedAi: false,
        model: null,
      };
    }

    if (eventType === 'ALL_DAILY_TASKS_COMPLETED') {
      return {
        title: 'All Daily Tasks Done',
        message: tamilFlavor
          ? `Super! Inniku ulla ella tasks-um mudichitinga. Nalla velai!`
          : `That's everything on today's list. Nicely done!`,
        highlights: [`${context.analytics.daily.completedToday} completed today`],
        usedAi: false,
        model: null,
      };
    }

    if (eventType === 'USER_ACTIVE_LATE') {
      return {
        title: 'Late-Night Check-In',
        message: `It's getting late past your usual rest time (${context.proactivePreferences.sleepStart}). If nothing urgent is pending, you might want to get some rest.`,
        highlights: [`Rest window: ${context.proactivePreferences.sleepStart}`],
        usedAi: false,
        model: null,
      };
    }

    if (eventType === 'FOLLOW_UP_DUE' && topItem) {
      return {
        title: 'Task Follow-Up',
        message: `Quick check-in on "${topItem.task.title}". Still planning to knock it out soon, or should we adjust its reminder?`,
        highlights: [topItem.reason],
        usedAi: false,
        model: null,
      };
    }

    if (eventType === 'REMINDER_DUE' && topItem) {
      return {
        title: 'Task Reminder',
        message: `Reminder for "${topItem.task.title}". Ready to start, or need a quick snooze?`,
        highlights: [topItem.task.priority.toUpperCase()],
        usedAi: false,
        model: null,
      };
    }

    return {
      title: 'Companion Check-In',
      message: topItem
        ? `Ready when you are — "${topItem.task.title}" is queued at #1.`
        : 'Everything looks clear in your task queue right now.',
      highlights: [],
      usedAi: false,
      model: null,
    };
  }

  async compose(params: {
    eventType: LunaEventType;
    priority: InterventionPriority;
    reason: string;
    context: ProactiveContextState;
    useAiCopy: boolean;
    focusTask?: TaskItem | null;
    signal?: AbortSignal;
  }): Promise<GeneratedProactiveMessage> {
    const localCopy = this.buildLocalCopy(params.eventType, params.context, params.focusTask);
    if (!params.useAiCopy) {
      return localCopy;
    }

    const digest = buildSnapshotDigest(params.eventType, params.context, params.focusTask);
    if (digest === this.lastDigest && this.lastAiReply) {
      return {
        ...localCopy,
        message: this.lastAiReply,
        usedAi: false, // Reused locally without spending another API call
        model: this.lastAiModel,
      };
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 9000);
    if (params.signal) {
      params.signal.addEventListener('abort', () => controller.abort(), { once: true });
    }

    try {
      const snapshot = formatContextSnapshot(
        params.context.tasks,
        params.context.analytics,
        params.context.notificationPreferences,
        params.context.now,
      );
      const session = await authService.getSession().catch(() => null);
      if (!session) {
        const localMemCtx = await memoryEngine
          .getPromptContext(`${params.eventType} ${params.focusTask?.title ?? ''} ${params.reason}`, 4)
          .catch(() => '');
        if (localMemCtx) {
          snapshot.memory_context = localMemCtx;
        }
      }
      const headers = await buildBackendHeaders();
      const response = await fetch(resolveBackendUrl('/api/v1/proactive/compose'), {
        method: 'POST',
        headers,
        body: JSON.stringify({
          event_type: params.eventType,
          priority: params.priority,
          language_preference: params.context.proactivePreferences.languagePreference,
          personality_intensity: params.context.proactivePreferences.personalityIntensity,
          reason: params.reason,
          focus_task_title:
            params.focusTask?.title ?? params.context.prioritizedTasks[0]?.task.title ?? null,
          unfinished_prior_titles: params.context.unfinishedPriorDayTasks
            .slice(0, 5)
            .map((t) => t.title),
          context: snapshot,
        }),
        signal: controller.signal,
      });

      if (!response.ok) {
        return localCopy;
      }

      const data = (await response.json()) as { message?: string; model?: string };
      const aiText = (data.message ?? '').trim();
      if (!aiText) {
        return localCopy;
      }

      this.lastDigest = digest;
      this.lastAiReply = aiText;
      this.lastAiModel = data.model ?? null;

      return {
        ...localCopy,
        message: aiText,
        usedAi: true,
        model: data.model ?? null,
      };
    } catch {
      // Offline / backend failure cleanly falls back to verified local natural templates.
      return localCopy;
    } finally {
      clearTimeout(timer);
    }
  }

  resetDigestCache(): void {
    this.lastDigest = '';
    this.lastAiReply = null;
    this.lastAiModel = null;
  }
}
