import { isApproachingDeadline, isOverdueDeadline } from '@/core/dateTime';
import type { PrioritizedTask, TaskItem, TaskPriority } from '@/core/types';

const PRIORITY_WEIGHTS: Record<TaskPriority, number> = {
  critical: 100,
  high: 70,
  medium: 42,
  low: 18,
};

export function scoreTask(
  task: TaskItem,
  now: Date = new Date(),
  deadlineLeadMinutes: number = 60,
): PrioritizedTask {
  if (task.status === 'completed') {
    return {
      task,
      score: -100,
      reason: 'Completed',
      isOverdue: false,
      isApproaching: false,
    };
  }

  let score = PRIORITY_WEIGHTS[task.priority];
  const reasons: string[] = [];

  const overdue = isOverdueDeadline(task.deadline, task.status, now);
  const approaching = isApproachingDeadline(task.deadline, task.status, deadlineLeadMinutes, now);

  if (task.priority === 'critical' || task.priority === 'high') {
    reasons.push(`${task.priority === 'critical' ? 'Critical' : 'High'} priority`);
  }

  if (task.deadline) {
    const diffHours = (new Date(task.deadline).getTime() - now.getTime()) / (60 * 60 * 1000);
    if (overdue) {
      const overdueHours = Math.min(72, Math.abs(diffHours));
      score += 95 + Math.round(overdueHours * 1.5);
      reasons.unshift('Overdue');
    } else if (diffHours <= 2) {
      score += 80;
      reasons.unshift('Due within 2h');
    } else if (diffHours <= 8) {
      score += 56;
      reasons.unshift('Due today');
    } else if (diffHours <= 24) {
      score += 38;
      reasons.unshift('Due in 24h');
    } else if (diffHours <= 72) {
      score += 20;
    } else {
      score += 8;
    }
  }

  if (task.estimatedMinutes && task.estimatedMinutes > 0) {
    if (task.estimatedMinutes <= 15) {
      // Quick-win efficiency boost when paired with urgency/priority
      score += 14;
      reasons.push(`${task.estimatedMinutes}m quick win`);
    } else if (task.estimatedMinutes <= 45) {
      score += 8;
      reasons.push(`${task.estimatedMinutes}m`);
    } else if (task.estimatedMinutes >= 120) {
      // Slightly prioritize getting long deep-work blocks started when urgent
      score += overdue || approaching ? 10 : 3;
      reasons.push(`${task.estimatedMinutes}m focus`);
    } else {
      score += 5;
      reasons.push(`${task.estimatedMinutes}m`);
    }
  }

  if (task.subtasks.length > 0) {
    const doneCount = task.subtasks.filter((st) => st.completed).length;
    if (doneCount > 0 && doneCount < task.subtasks.length) {
      // Momentum bonus for partially completed multi-step tasks
      score += 10;
      reasons.push(`${doneCount}/${task.subtasks.length} steps`);
    }
  }

  return {
    task,
    score,
    reason: reasons.length > 0 ? reasons.join(' · ') : 'Standard priority',
    isOverdue: overdue,
    isApproaching: approaching,
  };
}

export function prioritizeTasks(
  tasks: TaskItem[],
  now: Date = new Date(),
  deadlineLeadMinutes: number = 60,
): PrioritizedTask[] {
  return tasks
    .map((task) => scoreTask(task, now, deadlineLeadMinutes))
    .sort((a, b) => {
      if (a.task.status !== b.task.status) {
        return a.task.status === 'pending' ? -1 : 1;
      }
      if (b.score !== a.score) {
        return b.score - a.score;
      }
      if (a.task.deadline && b.task.deadline) {
        return new Date(a.task.deadline).getTime() - new Date(b.task.deadline).getTime();
      }
      if (a.task.deadline) {
        return -1;
      }
      if (b.task.deadline) {
        return 1;
      }
      return b.task.createdAt.localeCompare(a.task.createdAt);
    });
}
