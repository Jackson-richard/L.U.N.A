import { Platform } from 'react-native';
import {
  AndroidImportance,
  cancelScheduledNotificationAsync,
  getPermissionsAsync,
  requestPermissionsAsync,
  SchedulableTriggerInputTypes,
  scheduleNotificationAsync,
  setNotificationCategoryAsync,
  setNotificationChannelAsync,
  setNotificationHandler,
} from 'expo-notifications';

import { parseTimeHHMM, shiftPastQuietHours } from '@/core/dateTime';
import { logger } from '@/core/logger';
import type {
  NotificationPreferences,
  ReminderKind,
  ScheduledReminderRecord,
  TaskItem,
} from '@/core/types';
import { getLunaDatabase, type SqliteExecutor } from '@/database/sqliteClient';
import { preferencesRepository } from '@/engines/preferences/preferencesRepository';
import { backgroundNativeBridge } from '@/native/android/backgroundNative';

export const LUNA_REMINDER_CHANNEL_ID = 'luna_reminders';
export const LUNA_BRIEFING_CHANNEL_ID = 'luna_briefings';
export const LUNA_TASK_CATEGORY_ID = 'luna_task_reminder';

export const NOTIFICATION_ACTION_COMPLETE = 'LUNA_ACTION_COMPLETE';
export const NOTIFICATION_ACTION_SNOOZE_15M = 'LUNA_ACTION_SNOOZE_15M';

interface ReminderRow {
  id: string;
  task_id: string | null;
  kind: ReminderKind;
  scheduled_for: string;
  notification_id: string | null;
  status: ScheduledReminderRecord['status'];
  dedupe_key: string;
  created_at: string;
  updated_at: string;
}

export interface NotificationPlatformAdapter {
  configureForegroundHandler(): void;
  setupChannelsAndCategories(): Promise<void>;
  getPermissionStatus(): Promise<'granted' | 'denied' | 'undetermined'>;
  requestPermissions(): Promise<'granted' | 'denied' | 'undetermined'>;
  scheduleAtDate(params: {
    title: string;
    body: string;
    date: Date;
    channelId: string;
    categoryIdentifier?: string;
    data: Record<string, unknown>;
  }): Promise<string | null>;
  scheduleDaily(params: {
    title: string;
    body: string;
    hour: number;
    minute: number;
    channelId: string;
    data: Record<string, unknown>;
  }): Promise<string | null>;
  cancel(notificationId: string): Promise<void>;
}

const expoNotificationsAdapter: NotificationPlatformAdapter = {
  configureForegroundHandler() {
    setNotificationHandler({
      handleNotification: async () => ({
        shouldShowBanner: true,
        shouldShowList: true,
        shouldPlaySound: true,
        shouldSetBadge: false,
      }),
    });
  },
  async setupChannelsAndCategories() {
    if (Platform.OS === 'web') {
      return;
    }
    if (Platform.OS === 'android') {
      await setNotificationChannelAsync(LUNA_REMINDER_CHANNEL_ID, {
        name: 'LUNA Task Reminders',
        importance: AndroidImportance.HIGH,
        vibrationPattern: [0, 200, 150, 200],
        lightColor: '#7C5CFF',
      });
      await setNotificationChannelAsync(LUNA_BRIEFING_CHANNEL_ID, {
        name: 'LUNA Daily Briefings',
        importance: AndroidImportance.DEFAULT,
        lightColor: '#38BDF8',
      });
    }
    await setNotificationCategoryAsync(LUNA_TASK_CATEGORY_ID, [
      {
        identifier: NOTIFICATION_ACTION_COMPLETE,
        buttonTitle: 'Complete',
        options: { opensAppToForeground: false },
      },
      {
        identifier: NOTIFICATION_ACTION_SNOOZE_15M,
        buttonTitle: 'Snooze 15m',
        options: { opensAppToForeground: false },
      },
    ]);
  },
  async getPermissionStatus() {
    if (Platform.OS === 'web') {
      return 'undetermined';
    }
    const perm = await getPermissionsAsync();
    if (perm.granted) return 'granted';
    return perm.canAskAgain ? 'undetermined' : 'denied';
  },
  async requestPermissions() {
    if (Platform.OS === 'web') {
      return 'undetermined';
    }
    const existing = await getPermissionsAsync();
    if (existing.granted) {
      return 'granted';
    }
    const requested = await requestPermissionsAsync();
    if (requested.granted) return 'granted';
    return requested.canAskAgain ? 'undetermined' : 'denied';
  },
  async scheduleAtDate({ title, body, date, channelId, categoryIdentifier, data }) {
    if (Platform.OS === 'web') {
      return null;
    }
    return scheduleNotificationAsync({
      content: {
        title,
        body,
        categoryIdentifier,
        data,
        sound: 'default',
      },
      trigger: {
        type: SchedulableTriggerInputTypes.DATE,
        date,
        channelId,
        delivery: 'bestEffort',
      },
    });
  },
  async scheduleDaily({ title, body, hour, minute, channelId, data }) {
    if (Platform.OS === 'web') {
      return null;
    }
    return scheduleNotificationAsync({
      content: {
        title,
        body,
        data,
        sound: 'default',
      },
      trigger: {
        type: SchedulableTriggerInputTypes.DAILY,
        hour,
        minute,
        channelId,
        delivery: 'bestEffort',
      },
    });
  },
  async cancel(notificationId: string) {
    if (Platform.OS === 'web' || !notificationId) {
      return;
    }
    await cancelScheduledNotificationAsync(notificationId).catch(() => undefined);
  },
};

function mapRow(row: ReminderRow): ScheduledReminderRecord {
  return {
    id: row.id,
    taskId: row.task_id,
    kind: row.kind,
    scheduledFor: row.scheduled_for,
    notificationId: row.notification_id,
    status: row.status,
    dedupeKey: row.dedupe_key,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export class ReminderScheduler {
  private initialized = false;

  constructor(
    private readonly getDb: () => Promise<SqliteExecutor> = getLunaDatabase,
    private readonly adapter: NotificationPlatformAdapter = expoNotificationsAdapter,
    private readonly getPrefs: () => Promise<NotificationPreferences> = () =>
      preferencesRepository.getNotificationPreferences(),
  ) {}

  async initialize(): Promise<void> {
    if (this.initialized) {
      return;
    }
    this.adapter.configureForegroundHandler();
    await this.adapter.setupChannelsAndCategories().catch((err) => {
      logger.warn('ReminderScheduler', 'Channel/category setup warning', {
        message: err instanceof Error ? err.message : String(err),
      });
    });
    this.initialized = true;
  }

  async getPermissionStatus(): Promise<'granted' | 'denied' | 'undetermined'> {
    return this.adapter.getPermissionStatus();
  }

  async requestPermissions(): Promise<'granted' | 'denied' | 'undetermined'> {
    return this.adapter.requestPermissions();
  }

  async scheduleTaskReminder(
    task: TaskItem,
    targetIso: string,
    options?: { kind?: 'task_reminder' | 'deadline_approaching'; status?: 'scheduled' | 'snoozed'; now?: Date },
  ): Promise<ScheduledReminderRecord | null> {
    const prefs = await this.getPrefs();
    const kind = options?.kind ?? 'task_reminder';
    const status = options?.status ?? 'scheduled';
    const now = options?.now ?? new Date();

    if (!prefs.remindersEnabled) {
      return null;
    }
    if (kind === 'deadline_approaching' && !prefs.deadlineAlertsEnabled) {
      return null;
    }
    if (task.status === 'completed') {
      return null;
    }

    const rawDate = new Date(targetIso);
    if (Number.isNaN(rawDate.getTime())) {
      return null;
    }

    // Shift past quiet hours if enabled
    const effectiveDate = shiftPastQuietHours(rawDate, prefs);
    if (effectiveDate.getTime() <= now.getTime()) {
      return null;
    }

    const dedupeKey = `${kind}:${task.id}`;
    const db = await this.getDb();
    const existing = await db.getFirstAsync<ReminderRow>(
      'SELECT * FROM reminders WHERE dedupe_key = ?',
      dedupeKey,
    );

    // Prevent duplicate scheduling if identical timestamp and already active
    if (
      existing &&
      existing.status === status &&
      existing.scheduled_for === effectiveDate.toISOString() &&
      existing.notification_id
    ) {
      return mapRow(existing);
    }

    if (existing?.notification_id) {
      await this.adapter.cancel(existing.notification_id);
    }

    const title =
      kind === 'deadline_approaching'
        ? `Deadline approaching: ${task.title}`
        : status === 'snoozed'
          ? `Snoozed reminder: ${task.title}`
          : `Reminder: ${task.title}`;
    const body =
      task.estimatedMinutes && task.estimatedMinutes > 0
        ? `${task.priority.toUpperCase()} priority · ~${task.estimatedMinutes}m`
        : `${task.priority.toUpperCase()} priority task`;

    const notificationId = await this.adapter.scheduleAtDate({
      title,
      body,
      date: effectiveDate,
      channelId: LUNA_REMINDER_CHANNEL_ID,
      categoryIdentifier: LUNA_TASK_CATEGORY_ID,
      data: {
        kind,
        taskId: task.id,
        scheduledFor: effectiveDate.toISOString(),
      },
    });

    await backgroundNativeBridge
      .scheduleAlarm({
        id: `rem:${dedupeKey}`,
        kind: 'reminder',
        targetId: task.id,
        title,
        body,
        triggerAtMs: effectiveDate.getTime(),
        requiresNetwork: false,
      })
      .catch(() => undefined);

    const timestamp = now.toISOString();
    const id = existing?.id ?? `rem-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

    await db.runAsync(
      `INSERT INTO reminders (id, task_id, kind, scheduled_for, notification_id, status, dedupe_key, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(dedupe_key) DO UPDATE SET
         scheduled_for = excluded.scheduled_for,
         notification_id = excluded.notification_id,
         status = excluded.status,
         updated_at = excluded.updated_at`,
      id,
      task.id,
      kind,
      effectiveDate.toISOString(),
      notificationId,
      status,
      dedupeKey,
      existing?.created_at ?? timestamp,
      timestamp,
    );

    const saved = await db.getFirstAsync<ReminderRow>(
      'SELECT * FROM reminders WHERE dedupe_key = ?',
      dedupeKey,
    );
    return saved ? mapRow(saved) : null;
  }

  async cancelTaskReminders(
    taskId: string,
    reason: 'cancelled' | 'completed' = 'cancelled',
  ): Promise<void> {
    const db = await this.getDb();
    const rows = await db.getAllAsync<ReminderRow>(
      'SELECT * FROM reminders WHERE task_id = ? AND status IN (?, ?)',
      taskId,
      'scheduled',
      'snoozed',
    );

    for (const row of rows) {
      if (row.notification_id) {
        await this.adapter.cancel(row.notification_id);
      }
      await backgroundNativeBridge.cancelAlarm(`rem:${row.dedupe_key}`).catch(() => undefined);
    }

    await db.runAsync(
      'UPDATE reminders SET status = ?, notification_id = NULL, updated_at = ? WHERE task_id = ? AND status IN (?, ?)',
      reason,
      new Date().toISOString(),
      taskId,
      'scheduled',
      'snoozed',
    );
  }

  async cancelReminderByDedupeKey(
    dedupeKey: string,
    reason: 'cancelled' | 'completed' = 'cancelled',
  ): Promise<void> {
    const db = await this.getDb();
    const row = await db.getFirstAsync<ReminderRow>(
      'SELECT * FROM reminders WHERE dedupe_key = ? AND status IN (?, ?)',
      dedupeKey,
      'scheduled',
      'snoozed',
    );
    if (!row) {
      return;
    }
    if (row.notification_id) {
      await this.adapter.cancel(row.notification_id);
    }
    await backgroundNativeBridge.cancelAlarm(`rem:${row.dedupe_key}`).catch(() => undefined);
    await db.runAsync(
      'UPDATE reminders SET status = ?, notification_id = NULL, updated_at = ? WHERE id = ?',
      reason,
      new Date().toISOString(),
      row.id,
    );
  }

  async syncDailyRitualSchedules(prefsOverride?: NotificationPreferences): Promise<void> {
    const prefs = prefsOverride ?? (await this.getPrefs());
    await this.syncDailySingle(
      'morning_briefing',
      prefs.remindersEnabled && prefs.morningBriefingEnabled,
      prefs.morningBriefingTime,
      prefs,
      'L.U.N.A. Morning Briefing',
      'Review today’s prioritized tasks and focus blocks.',
    );
    await this.syncDailySingle(
      'evening_review',
      prefs.remindersEnabled && prefs.eveningReviewEnabled,
      prefs.eveningReviewTime,
      prefs,
      'L.U.N.A. Evening Review',
      'Wrap up completed progress and prepare tomorrow’s plan.',
    );
  }

  private async syncDailySingle(
    kind: 'morning_briefing' | 'evening_review',
    enabled: boolean,
    hhmm: string,
    prefs: NotificationPreferences,
    title: string,
    body: string,
  ): Promise<void> {
    const dedupeKey = `daily:${kind}`;
    const db = await this.getDb();
    const existing = await db.getFirstAsync<ReminderRow>(
      'SELECT * FROM reminders WHERE dedupe_key = ?',
      dedupeKey,
    );

    if (!enabled) {
      if (existing?.notification_id) {
        await this.adapter.cancel(existing.notification_id);
      }
      if (existing && existing.status !== 'cancelled') {
        await db.runAsync(
          'UPDATE reminders SET status = ?, notification_id = NULL, updated_at = ? WHERE dedupe_key = ?',
          'cancelled',
          new Date().toISOString(),
          dedupeKey,
        );
      }
      return;
    }

    const parsed = parseTimeHHMM(hhmm);
    const probe = new Date();
    probe.setHours(parsed.hour, parsed.minute, 0, 0);
    const adjusted = shiftPastQuietHours(probe, prefs);
    const adjustedHour = adjusted.getHours();
    const adjustedMinute = adjusted.getMinutes();
    const scheduleTag = `${String(adjustedHour).padStart(2, '0')}:${String(adjustedMinute).padStart(2, '0')}`;

    if (
      existing &&
      existing.status === 'scheduled' &&
      existing.scheduled_for === scheduleTag &&
      existing.notification_id
    ) {
      return;
    }

    if (existing?.notification_id) {
      await this.adapter.cancel(existing.notification_id);
    }

    const notificationId = await this.adapter.scheduleDaily({
      title,
      body,
      hour: adjustedHour,
      minute: adjustedMinute,
      channelId: LUNA_BRIEFING_CHANNEL_ID,
      data: { kind },
    });

    const nowIso = new Date().toISOString();
    const id = existing?.id ?? `rem-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    await db.runAsync(
      `INSERT INTO reminders (id, task_id, kind, scheduled_for, notification_id, status, dedupe_key, created_at, updated_at)
       VALUES (?, NULL, ?, ?, ?, 'scheduled', ?, ?, ?)
       ON CONFLICT(dedupe_key) DO UPDATE SET
         scheduled_for = excluded.scheduled_for,
         notification_id = excluded.notification_id,
         status = 'scheduled',
         updated_at = excluded.updated_at`,
      id,
      kind,
      scheduleTag,
      notificationId,
      dedupeKey,
      existing?.created_at ?? nowIso,
      nowIso,
    );
  }

  async listActiveReminders(): Promise<ScheduledReminderRecord[]> {
    const db = await this.getDb();
    const rows = await db.getAllAsync<ReminderRow>(
      'SELECT * FROM reminders WHERE status IN (?, ?) ORDER BY scheduled_for ASC',
      'scheduled',
      'snoozed',
    );
    return rows.map(mapRow);
  }

  async dispatchImmediateNotification(params: {
    title: string;
    body: string;
    isTaskRelated: boolean;
    data: Record<string, unknown>;
  }): Promise<string | null> {
    return this.adapter.scheduleAtDate({
      title: params.title,
      body: params.body,
      date: new Date(Date.now() + 1500),
      channelId: params.isTaskRelated ? LUNA_REMINDER_CHANNEL_ID : LUNA_BRIEFING_CHANNEL_ID,
      categoryIdentifier: params.isTaskRelated ? LUNA_TASK_CATEGORY_ID : undefined,
      data: params.data,
    });
  }

  async cancelNotification(notificationId: string): Promise<void> {
    await this.adapter.cancel(notificationId);
  }
}

export const reminderScheduler = new ReminderScheduler();
