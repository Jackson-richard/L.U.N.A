import type { ProactiveCategoryKey } from '@/core/types';
import { reminderScheduler, type ReminderScheduler } from '@/engines/background/reminderScheduler';

export interface NotificationDispatchResult {
  delivered: boolean;
  notificationId: string | null;
  error?: string;
}

export class NotificationDispatcher {
  private readonly dispatchedKeys = new Map<string, string>();

  constructor(private readonly scheduler: ReminderScheduler = reminderScheduler) {}

  async dispatch(params: {
    dedupeKey: string;
    title: string;
    message: string;
    category: ProactiveCategoryKey;
    taskId?: string | null;
  }): Promise<NotificationDispatchResult> {
    if (this.dispatchedKeys.has(params.dedupeKey)) {
      return {
        delivered: false,
        notificationId: this.dispatchedKeys.get(params.dedupeKey) ?? null,
        error: 'Duplicate proactive notification prevented.',
      };
    }

    try {
      const isTaskRelated = Boolean(params.taskId);
      const notificationId = await this.scheduler.dispatchImmediateNotification({
        title: params.title,
        body: params.message,
        isTaskRelated,
        data: {
          kind: `proactive:${params.category}`,
          taskId: params.taskId ?? null,
          dedupeKey: params.dedupeKey,
        },
      });
      if (notificationId) {
        this.dispatchedKeys.set(params.dedupeKey, notificationId);
      }
      return {
        delivered: true,
        notificationId,
      };
    } catch (err) {
      return {
        delivered: false,
        notificationId: null,
        error: err instanceof Error ? err.message : 'Notification dispatch failed.',
      };
    }
  }

  async cancelByDedupeKey(dedupeKey: string): Promise<void> {
    const notifId = this.dispatchedKeys.get(dedupeKey);
    if (!notifId) return;
    this.dispatchedKeys.delete(dedupeKey);
    await this.scheduler.cancelNotification(notifId);
  }
}
