import * as Notifications from 'expo-notifications';

import { shiftPastQuietHours } from '@/core/dateTime';
import type { WorkflowScheduleKind, WorkflowScheduleRecord } from '@/core/types';
import { domainEventBus } from '@/engines/events/eventBus';
import { preferencesRepository } from '@/engines/preferences/preferencesRepository';
import { backgroundNativeBridge } from '@/native/android/backgroundNative';
import type { WorkflowRepository } from './workflowRepository';

export class WorkflowScheduler {
  private unsubCompleted: (() => void) | null = null;
  private unsubDeadline: (() => void) | null = null;

  constructor(
    private readonly repo: WorkflowRepository,
    private readonly onTriggerWorkflow: (userId: string, workflowId: string) => Promise<void>,
  ) {}

  async initialize(getActiveUserId: () => Promise<string>): Promise<void> {
    this.unsubCompleted?.();
    this.unsubDeadline?.();

    this.unsubCompleted = domainEventBus.subscribeType('TASK_COMPLETED', (evt) => {
      if (!evt.entityId) return;
      void getActiveUserId().then((uid) =>
        this.handleTaskEventTrigger(uid, 'task_completed', evt.entityId!),
      );
    });

    this.unsubDeadline = domainEventBus.subscribeType('DEADLINE_APPROACHING', (evt) => {
      if (!evt.entityId) return;
      void getActiveUserId().then((uid) =>
        this.handleTaskEventTrigger(uid, 'deadline_approaching', evt.entityId!),
      );
    });

    const userId = await getActiveUserId();
    await this.reconcileDueAndMissedSchedules(userId);
  }

  dispose(): void {
    this.unsubCompleted?.();
    this.unsubDeadline?.();
    this.unsubCompleted = null;
    this.unsubDeadline = null;
  }

  async scheduleWorkflow(params: {
    userId: string;
    workflowId: string;
    templateId?: string | null;
    scheduleKind: WorkflowScheduleKind;
    cronOrTime: string;
    nextRunAt?: string | null;
    triggerTaskId?: string | null;
    triggerLeadMinutes?: number;
    missedPolicy?: 'skip' | 'run_once_recover';
  }): Promise<WorkflowScheduleRecord> {
    const now = new Date();
    let targetDate = params.nextRunAt ? new Date(params.nextRunAt) : null;

    if (!targetDate && /^\d{2}:\d{2}$/.test(params.cronOrTime.trim())) {
      const [hh, mm] = params.cronOrTime.trim().split(':').map(Number);
      targetDate = new Date(now);
      targetDate.setHours(hh, mm, 0, 0);
      if (targetDate.getTime() <= now.getTime()) {
        targetDate.setDate(targetDate.getDate() + 1);
      }
    }

    let notificationId: string | null = null;
    if (targetDate && targetDate.getTime() > now.getTime()) {
      const prefs = await preferencesRepository.getNotificationPreferences();
      const adjusted = shiftPastQuietHours(targetDate, prefs);
      targetDate = adjusted;
      try {
        notificationId = await Notifications.scheduleNotificationAsync({
          content: {
            title: 'L.U.N.A. Scheduled Workflow Ready',
            body: `Tap to open & run workflow (${params.scheduleKind}).`,
            data: { workflowId: params.workflowId },
          },
          trigger: {
            type: Notifications.SchedulableTriggerInputTypes.DATE,
            date: adjusted,
          },
        });
        await backgroundNativeBridge
          .scheduleAlarm({
            id: `wfsched:${params.workflowId}`,
            kind: 'workflow',
            targetId: params.workflowId,
            title: 'L.U.N.A. Scheduled Workflow Ready',
            body: `Workflow schedule (${params.scheduleKind}) is due.`,
            triggerAtMs: adjusted.getTime(),
            requiresNetwork: false,
          })
          .catch(() => undefined);
      } catch {
        notificationId = null;
      }
    }

    const record: WorkflowScheduleRecord = {
      id: `wfsched-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      workflowId: params.workflowId,
      templateId: params.templateId ?? null,
      userId: params.userId,
      scheduleKind: params.scheduleKind,
      cronOrTime: params.cronOrTime,
      nextRunAt: targetDate ? targetDate.toISOString() : null,
      lastRunAt: null,
      triggerTaskId: params.triggerTaskId ?? null,
      triggerLeadMinutes: params.triggerLeadMinutes ?? 60,
      notificationId,
      enabled: true,
      missedPolicy: params.missedPolicy ?? 'run_once_recover',
      lastDispatchedKey: null,
      createdAt: now.toISOString(),
      updatedAt: now.toISOString(),
    };
    return this.repo.upsertSchedule(record);
  }

  async reconcileDueAndMissedSchedules(userId: string, now: Date = new Date()): Promise<number> {
    const schedules = await this.repo.listSchedules(userId, true);
    let triggered = 0;

    for (const sched of schedules) {
      if (!sched.nextRunAt) continue;
      if (sched.scheduleKind === 'task_completed' || sched.scheduleKind === 'deadline_approaching') {
        continue;
      }

      const dueMs = new Date(sched.nextRunAt).getTime();
      if (!Number.isFinite(dueMs) || dueMs > now.getTime()) continue;

      const slotKey = `${sched.id}:${sched.nextRunAt.slice(0, 16)}`;
      if (sched.lastDispatchedKey === slotKey) {
        continue;
      }

      const nextRun = this.computeNextRun(sched, now);
      await this.repo.upsertSchedule({
        ...sched,
        lastRunAt: now.toISOString(),
        nextRunAt: nextRun,
        enabled: sched.scheduleKind === 'once' ? false : sched.enabled,
        lastDispatchedKey: slotKey,
        updatedAt: now.toISOString(),
      });

      if (sched.missedPolicy === 'run_once_recover') {
        triggered += 1;
        await domainEventBus.emit({
          type: 'WORKFLOW_SCHEDULE_TRIGGERED',
          entityId: sched.workflowId,
          dedupeKey: `WF_SCHED:${slotKey}`,
          payload: { scheduleId: sched.id, scheduleKind: sched.scheduleKind },
        });
        await this.onTriggerWorkflow(userId, sched.workflowId).catch(() => undefined);
      }
    }

    return triggered;
  }

  private async handleTaskEventTrigger(
    userId: string,
    kind: 'task_completed' | 'deadline_approaching',
    taskId: string,
  ): Promise<void> {
    const schedules = await this.repo.listSchedules(userId, true);
    const matching = schedules.filter(
      (s) => s.scheduleKind === kind && (!s.triggerTaskId || s.triggerTaskId === taskId),
    );
    for (const sched of matching) {
      const dispatchKey = `${kind}:${sched.id}:${taskId}`;
      if (sched.lastDispatchedKey === dispatchKey) continue;
      await this.repo.upsertSchedule({
        ...sched,
        lastRunAt: new Date().toISOString(),
        lastDispatchedKey: dispatchKey,
        updatedAt: new Date().toISOString(),
      });
      await this.onTriggerWorkflow(userId, sched.workflowId).catch(() => undefined);
    }
  }

  private computeNextRun(sched: WorkflowScheduleRecord, from: Date): string | null {
    if (sched.scheduleKind === 'once') return null;
    const next = new Date(from);
    if (sched.scheduleKind === 'daily') {
      next.setDate(next.getDate() + 1);
      return next.toISOString();
    }
    if (sched.scheduleKind === 'weekly') {
      next.setDate(next.getDate() + 7);
      return next.toISOString();
    }
    // custom interval hours fallback
    next.setHours(next.getHours() + 24);
    return next.toISOString();
  }
}
