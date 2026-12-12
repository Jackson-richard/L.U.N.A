import type { SQLiteBindValue } from 'expo-sqlite';

import type {
  NotificationPreferences,
  ProactivePreferences,
  TaskItem,
  VoicePreferences,
} from '@/core/types';
import { runMigrations } from '@/database/migrations';
import type { SqliteExecutor } from '@/database/sqliteClient';
import { ReminderScheduler, type NotificationPlatformAdapter } from '@/engines/background/reminderScheduler';
import { PersistentDomainEventBus } from '@/engines/events/eventBus';
import {
  DEFAULT_NOTIFICATION_PREFERENCES,
  DEFAULT_PROACTIVE_PREFERENCES,
  DEFAULT_VOICE_PREFERENCES,
  PreferencesRepository,
} from '@/engines/preferences/preferencesRepository';
import { BriefingGenerator } from '@/engines/proactive/briefingGenerator';
import { ContextEvaluator } from '@/engines/proactive/contextEvaluator';
import { CooldownManager } from '@/engines/proactive/cooldownManager';
import { EventProcessor } from '@/engines/proactive/eventProcessor';
import { FollowUpManager } from '@/engines/proactive/followUpManager';
import { InterventionPolicy } from '@/engines/proactive/interventionPolicy';
import { NotificationDispatcher } from '@/engines/proactive/notificationDispatcher';
import { PriorityEvaluator } from '@/engines/proactive/priorityEvaluator';
import { ProactiveHistoryRepository } from '@/engines/proactive/proactiveHistoryRepository';
import { VoiceDispatcher } from '@/engines/proactive/voiceDispatcher';
import { computeTaskAnalytics } from '@/engines/task/analytics';
import { prioritizeTasks } from '@/engines/task/prioritization';
import type { IVoiceEngine } from '@/engines/voice/voiceEngine';

jest.mock('expo-audio', () => ({
  createAudioPlayer: jest.fn(),
  setIsAudioActiveAsync: jest.fn(async () => undefined),
  setAudioModeAsync: jest.fn(async () => undefined),
  getRecordingPermissionsAsync: jest.fn(async () => ({ granted: false })),
  requestRecordingPermissionsAsync: jest.fn(async () => ({ granted: false })),
}));

class ProactiveSqliteDriver implements SqliteExecutor {
  public tables = new Set<string>();
  public migrations = new Map<number, { version: number; name: string; applied_at: string }>();
  public events = new Map<string, Record<string, unknown>>();
  public interventions = new Map<string, Record<string, unknown>>();
  public followUps = new Map<string, Record<string, unknown>>();
  public cooldowns = new Map<string, Record<string, unknown>>();
  public prefs = new Map<string, string>();
  public reminders = new Map<string, Record<string, unknown>>();

  async execAsync(source: string): Promise<void> {
    if (source.includes('proactive_interventions')) this.tables.add('proactive_interventions');
    if (source.includes('proactive_follow_ups')) this.tables.add('proactive_follow_ups');
    if (source.includes('proactive_cooldowns')) this.tables.add('proactive_cooldowns');
    if (source.includes('domain_events')) this.tables.add('domain_events');
    if (source.includes('reminders')) this.tables.add('reminders');
    if (source.includes('preferences')) this.tables.add('preferences');
  }

  async runAsync(source: string, ...params: SQLiteBindValue[]): Promise<{ changes: number }> {
    if (source.startsWith('INSERT INTO schema_migrations')) {
      const [version, name, applied_at] = params as [number, string, string];
      this.migrations.set(version, { version, name, applied_at });
      return { changes: 1 };
    }
    if (source.includes('INSERT INTO preferences')) {
      this.prefs.set(String(params[0]), String(params[1]));
      return { changes: 1 };
    }
    if (source.includes('INSERT OR IGNORE INTO domain_events')) {
      const [id, type, entity_id, dedupe_key, payload_json, created_at] = params as [
        string,
        string,
        string | null,
        string,
        string,
        string,
      ];
      if ([...this.events.values()].some((e) => e.dedupe_key === dedupe_key)) {
        return { changes: 0 };
      }
      this.events.set(id, {
        id,
        type,
        entity_id,
        dedupe_key,
        payload_json,
        created_at,
        processed_at: null,
      });
      return { changes: 1 };
    }
    if (source.startsWith('UPDATE domain_events SET processed_at')) {
      const [processed_at, id] = params as [string, string];
      const existing = this.events.get(id);
      if (existing) existing.processed_at = processed_at;
      return { changes: existing ? 1 : 0 };
    }
    if (source.includes('INSERT OR IGNORE INTO proactive_interventions')) {
      const [
        id,
        event_id,
        event_type,
        category,
        task_id,
        priority,
        reason,
        message,
        channel,
        status,
        dedupe_key,
        follow_up_status,
        used_ai,
        expires_at,
        created_at,
        updated_at,
      ] = params as [
        string,
        string | null,
        string,
        string,
        string | null,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        number,
        string | null,
        string,
        string,
      ];
      if ([...this.interventions.values()].some((i) => i.dedupe_key === dedupe_key)) {
        return { changes: 0 };
      }
      this.interventions.set(id, {
        id,
        event_id,
        event_type,
        category,
        task_id,
        priority,
        reason,
        message,
        channel,
        status,
        dedupe_key,
        user_response: null,
        follow_up_status,
        used_ai,
        expires_at,
        created_at,
        updated_at,
      });
      return { changes: 1 };
    }
    if (source.includes('UPDATE proactive_interventions') && source.includes("status = 'dismissed'")) {
      const [updated_at, id] = params as [string, string];
      const row = this.interventions.get(id);
      if (row) {
        row.status = 'dismissed';
        row.user_response = 'Dismissed by user';
        row.updated_at = updated_at;
      }
      return { changes: row ? 1 : 0 };
    }
    if (source.includes('INSERT INTO proactive_cooldowns')) {
      const [cooldown_key, last_triggered_at, expires_at, trigger_count_today, date_key] = params as [
        string,
        string,
        string,
        number,
        string,
      ];
      this.cooldowns.set(cooldown_key, {
        cooldown_key,
        last_triggered_at,
        expires_at,
        trigger_count_today,
        date_key,
      });
      return { changes: 1 };
    }
    if (source.includes('INSERT INTO proactive_follow_ups')) {
      const [
        id,
        task_id,
        trigger_event_type,
        category,
        next_run_at,
        max_attempts,
        last_reason,
        dedupe_key,
        created_at,
        updated_at,
      ] = params as [string, string, string, string, string, number, string, string, string, string];
      this.followUps.set(dedupe_key, {
        id,
        task_id,
        trigger_event_type,
        category,
        next_run_at,
        attempt_count: 0,
        max_attempts,
        status: 'scheduled',
        last_reason,
        dedupe_key,
        created_at,
        updated_at,
      });
      return { changes: 1 };
    }
    if (source.includes('UPDATE proactive_follow_ups') && source.includes('attempt_count =')) {
      const [attempt_count, status, next_run_at, updated_at, id] = params as [
        number,
        string,
        string,
        string,
        string,
      ];
      const row = [...this.followUps.values()].find((r) => r.id === id);
      if (row) {
        row.attempt_count = attempt_count;
        row.status = status;
        row.next_run_at = next_run_at;
        row.updated_at = updated_at;
      }
      return { changes: row ? 1 : 0 };
    }
    if (source.includes('UPDATE proactive_follow_ups') && source.includes("status = 'cancelled'")) {
      const [updated_at, task_id] = params as [string, string];
      let changes = 0;
      for (const row of this.followUps.values()) {
        if (row.task_id === task_id && row.status === 'scheduled') {
          row.status = 'cancelled';
          row.updated_at = updated_at;
          changes += 1;
        }
      }
      return { changes };
    }
    return { changes: 0 };
  }

  async getFirstAsync<T>(source: string, ...params: SQLiteBindValue[]): Promise<T | null> {
    if (source.includes('FROM preferences WHERE key = ?')) {
      const val = this.prefs.get(String(params[0]));
      return val ? ({ value_json: val } as unknown as T) : null;
    }
    if (source.includes('FROM domain_events WHERE dedupe_key = ?')) {
      const found = [...this.events.values()].find((e) => e.dedupe_key === params[0]);
      return (found ?? null) as unknown as T | null;
    }
    if (source.includes('FROM proactive_interventions WHERE dedupe_key = ?')) {
      const found = [...this.interventions.values()].find((i) => i.dedupe_key === params[0]);
      return (found ?? null) as unknown as T | null;
    }
    if (source.includes('FROM proactive_interventions WHERE id = ?')) {
      return (this.interventions.get(String(params[0])) ?? null) as unknown as T | null;
    }
    if (source.includes('SELECT COUNT(*) AS count FROM proactive_interventions')) {
      const prefix = String(params[0]).replace('%', '');
      const count = [...this.interventions.values()].filter(
        (i) =>
          (i.status === 'delivered' || i.status === 'responded') &&
          String(i.created_at).startsWith(prefix),
      ).length;
      return { count } as unknown as T;
    }
    if (source.includes('FROM proactive_cooldowns WHERE cooldown_key = ?')) {
      return (this.cooldowns.get(String(params[0])) ?? null) as unknown as T | null;
    }
    if (source.includes('FROM proactive_follow_ups WHERE dedupe_key = ?')) {
      return (this.followUps.get(String(params[0])) ?? null) as unknown as T | null;
    }
    if (source.includes('FROM proactive_follow_ups WHERE id = ?')) {
      const found = [...this.followUps.values()].find((r) => r.id === params[0]);
      return (found ?? null) as unknown as T | null;
    }
    return null;
  }

  async getAllAsync<T>(source: string, ...params: SQLiteBindValue[]): Promise<T[]> {
    if (source.includes('FROM schema_migrations')) {
      return [...this.migrations.values()] as unknown as T[];
    }
    if (source.includes('FROM domain_events WHERE processed_at IS NULL')) {
      return [...this.events.values()]
        .filter((e) => e.processed_at === null)
        .sort((a, b) => String(a.created_at).localeCompare(String(b.created_at))) as unknown as T[];
    }
    if (source.includes('FROM domain_events ORDER BY')) {
      return [...this.events.values()]
        .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at))) as unknown as T[];
    }
    if (source.includes('FROM proactive_interventions ORDER BY')) {
      return [...this.interventions.values()]
        .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at))) as unknown as T[];
    }
    if (source.includes('FROM proactive_follow_ups') && source.includes('next_run_at <=')) {
      const cutoff = String(params[0]);
      return [...this.followUps.values()]
        .filter((r) => r.status === 'scheduled' && String(r.next_run_at) <= cutoff) as unknown as T[];
    }
    if (source.includes("FROM proactive_follow_ups WHERE status = 'scheduled'")) {
      return [...this.followUps.values()].filter((r) => r.status === 'scheduled') as unknown as T[];
    }
    return [];
  }
}

function makeTask(overrides: Partial<TaskItem>): TaskItem {
  const now = '2026-12-05T08:00:00.000Z';
  return {
    id: 'task-1',
    title: 'Prepare board update',
    notes: null,
    category: 'work',
    priority: 'high',
    status: 'pending',
    deadline: null,
    estimatedMinutes: 30,
    recurrenceRule: 'none',
    recurrenceInterval: 1,
    reminderAt: null,
    snoozedUntil: null,
    reminderNotificationId: null,
    subtasks: [],
    createdAt: now,
    updatedAt: now,
    completedAt: null,
    ...overrides,
  };
}

function makeHarness(adapter: NotificationPlatformAdapter) {
  const db = new ProactiveSqliteDriver();
  const getDb = async () => db;
  const eventBus = new PersistentDomainEventBus(getDb);
  const prefsRepo = new PreferencesRepository(getDb);
  const scheduler = new ReminderScheduler(getDb, adapter);
  const cooldowns = new CooldownManager(getDb);
  const history = new ProactiveHistoryRepository(getDb);
  const followUps = new FollowUpManager(getDb);
  const policy = new InterventionPolicy(cooldowns, history);
  const briefing = new BriefingGenerator();
  const priorityEvaluator = new PriorityEvaluator();
  const contextEvaluator = new ContextEvaluator();

  const speakMock = jest.fn(async (rawText: string) => ({
    spokenText: rawText,
    interrupted: false,
    metrics: { usedOfflineFallback: false },
  }));
  const mockVoice: IVoiceEngine = {
    id: 'voice',
    name: 'Voice Engine',
    readiness: 'active_cloud',
    summary: 'Mock Voice Engine',
    getState: jest.fn(() => 'IDLE' as const),
    subscribeState: jest.fn(() => jest.fn()),
    checkStatus: jest.fn(),
    speakText: speakMock,
    startListening: jest.fn(),
    stopListening: jest.fn(),
    interrupt: jest.fn(),
    cleanup: jest.fn(),
  };
  const voiceDispatcher = new VoiceDispatcher(mockVoice);
  const notificationDispatcher = new NotificationDispatcher(scheduler);

  const processor = new EventProcessor(
    eventBus,
    priorityEvaluator,
    policy,
    cooldowns,
    history,
    followUps,
    briefing,
    voiceDispatcher,
    notificationDispatcher,
  );

  return {
    db,
    getDb,
    eventBus,
    prefsRepo,
    cooldowns,
    history,
    followUps,
    briefing,
    contextEvaluator,
    voiceDispatcher,
    mockVoice,
    speakMock,
    notificationDispatcher,
    processor,
  };
}

describe('Phase 5 Proactive Intelligence Engine', () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
    jest.restoreAllMocks();
  });

  const makeAdapter = (): NotificationPlatformAdapter => ({
    configureForegroundHandler: jest.fn(),
    setupChannelsAndCategories: jest.fn(async () => undefined),
    getPermissionStatus: jest.fn(async () => 'granted' as const),
    requestPermissions: jest.fn(async () => 'granted' as const),
    scheduleAtDate: jest.fn(async () => `notif-${Math.random().toString(36).slice(2, 6)}`),
    scheduleDaily: jest.fn(async () => 'daily-notif'),
    cancel: jest.fn(async () => undefined),
  });

  it('applies v4 migration and persists/clamps ProactivePreferences', async () => {
    const db = new ProactiveSqliteDriver();
    const applied = await runMigrations(db);
    expect(applied).toContain(4);
    expect(db.tables.has('proactive_interventions')).toBe(true);
    expect(db.tables.has('proactive_follow_ups')).toBe(true);
    expect(db.tables.has('proactive_cooldowns')).toBe(true);

    const repo = new PreferencesRepository(async () => db);
    const updated = await repo.updateProactivePreferences({
      maxDailyInterventions: 99,
      followUpFrequencyMinutes: 5,
      personalityIntensity: 'engaged',
      sleepStart: '23:30',
      sleepEnd: '07:00',
    });
    expect(updated.maxDailyInterventions).toBe(25);
    expect(updated.followUpFrequencyMinutes).toBe(15);
    expect(updated.personalityIntensity).toBe('engaged');

    const reloaded = await repo.getProactivePreferences();
    expect(reloaded).toEqual(updated);
  });

  it('delivers proactive voice when foreground+idle and prevents concurrent voice collisions', async () => {
    const adapter = makeAdapter();
    const h = makeHarness(adapter);
    await runMigrations(h.db);

    globalThis.fetch = jest.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        message: 'Hey! Prepare board update is due in 15 minutes.',
        model: 'gemini-2.5-flash',
      }),
    })) as unknown as typeof fetch;

    const now = new Date('2026-12-05T14:00:00.000Z');
    const urgentTask = makeTask({
      id: 't-urgent',
      priority: 'critical',
      deadline: new Date(now.getTime() + 15 * 60_000).toISOString(),
    });

    const ctxIdle = h.contextEvaluator.evaluate({
      now,
      isForeground: true,
      isVoiceConversationActive: false,
      tasks: [urgentTask],
      prioritizedTasks: prioritizeTasks([urgentTask], now),
      analytics: computeTaskAnalytics([urgentTask], now),
      recentInteractionCount: 0,
      interventionsTodayCount: 0,
      notificationPreferences: { ...DEFAULT_NOTIFICATION_PREFERENCES, quietHoursEnabled: false },
      proactivePreferences: { ...DEFAULT_PROACTIVE_PREFERENCES, sleepScheduleEnabled: false },
      voicePreferences: DEFAULT_VOICE_PREFERENCES,
    });

    const emitted = await h.eventBus.emit({
      type: 'DEADLINE_APPROACHING',
      entityId: urgentTask.id,
      dedupeKey: 'DEADLINE_APPROACHING:t-urgent:1',
      payload: { taskId: urgentTask.id },
      createdAt: now.toISOString(),
    });

    const record = await h.processor.processSingleEvent(emitted.event, ctxIdle);
    expect(record?.status).toBe('delivered');
    expect(record?.channel).toBe('voice');
    expect(record?.priority).toBe('CRITICAL');
    expect(h.speakMock).toHaveBeenCalledTimes(1);

    // Concurrent voice check: when user is actively speaking/listening, never speak over them
    h.speakMock.mockClear();
    const ctxBusy = h.contextEvaluator.evaluate({
      now,
      isForeground: true,
      isVoiceConversationActive: true,
      tasks: [urgentTask],
      prioritizedTasks: prioritizeTasks([urgentTask], now),
      analytics: computeTaskAnalytics([urgentTask], now),
      recentInteractionCount: 1,
      interventionsTodayCount: 1,
      notificationPreferences: { ...DEFAULT_NOTIFICATION_PREFERENCES, quietHoursEnabled: false },
      proactivePreferences: { ...DEFAULT_PROACTIVE_PREFERENCES, sleepScheduleEnabled: false },
      voicePreferences: DEFAULT_VOICE_PREFERENCES,
    });

    const emitted2 = await h.eventBus.emit({
      type: 'TASK_OVERDUE',
      entityId: urgentTask.id,
      dedupeKey: 'TASK_OVERDUE:t-urgent:2',
      payload: { taskId: urgentTask.id },
      createdAt: now.toISOString(),
    });
    const record2 = await h.processor.processSingleEvent(emitted2.event, ctxBusy);
    expect(record2?.channel).toBe('in_app');
    expect(h.speakMock).not.toHaveBeenCalled();
  });

  it('uses notifications in background, enforces quiet hours, cooldowns, max daily caps, and duplicates', async () => {
    const adapter = makeAdapter();
    const h = makeHarness(adapter);
    await runMigrations(h.db);

    const notifPrefs: NotificationPreferences = {
      ...DEFAULT_NOTIFICATION_PREFERENCES,
      quietHoursEnabled: true,
      quietHoursStart: '22:00',
      quietHoursEnd: '07:00',
    };
    const proactivePrefs: ProactivePreferences = {
      ...DEFAULT_PROACTIVE_PREFERENCES,
      sleepScheduleEnabled: false,
      maxDailyInterventions: 1,
    };
    const voicePrefs: VoicePreferences = DEFAULT_VOICE_PREFERENCES;

    // 1. Quiet hours suppress NORMAL intervention
    const lateQuiet = new Date('2026-12-05T22:30:00');
    const quietCtx = h.contextEvaluator.evaluate({
      now: lateQuiet,
      isForeground: false,
      isVoiceConversationActive: false,
      tasks: [],
      prioritizedTasks: [],
      analytics: computeTaskAnalytics([], lateQuiet),
      recentInteractionCount: 0,
      interventionsTodayCount: 0,
      notificationPreferences: notifPrefs,
      proactivePreferences: proactivePrefs,
      voicePreferences: voicePrefs,
    });
    const evQuiet = await h.eventBus.emit({
      type: 'DAILY_REVIEW_DUE',
      entityId: '2026-12-05',
      dedupeKey: 'DAILY_REVIEW_DUE:quiet',
      payload: {},
      createdAt: lateQuiet.toISOString(),
    });
    const suppressed = await h.processor.processSingleEvent(evQuiet.event, quietCtx);
    expect(suppressed?.status).toBe('suppressed');
    expect(suppressed?.reason).toContain('quiet hours');

    // 2. Daytime background delivery -> Notification channel
    globalThis.fetch = jest.fn(async () => {
      throw new Error('Offline'); // Tests offline fallback cleanly too!
    }) as unknown as typeof fetch;

    const dayNow = new Date('2026-12-05T10:00:00');
    const taskA = makeTask({ id: 't-a', priority: 'high' });
    const bgCtx = h.contextEvaluator.evaluate({
      now: dayNow,
      isForeground: false,
      isVoiceConversationActive: false,
      tasks: [taskA],
      prioritizedTasks: prioritizeTasks([taskA], dayNow),
      analytics: computeTaskAnalytics([taskA], dayNow),
      recentInteractionCount: 0,
      interventionsTodayCount: 0,
      notificationPreferences: notifPrefs,
      proactivePreferences: proactivePrefs,
      voicePreferences: voicePrefs,
    });

    const evDay = await h.eventBus.emit({
      type: 'DAILY_BRIEFING_DUE',
      entityId: '2026-12-05',
      dedupeKey: 'DAILY_BRIEFING_DUE:2026-12-05',
      payload: {},
      createdAt: dayNow.toISOString(),
    });
    const delivered = await h.processor.processSingleEvent(evDay.event, bgCtx);
    expect(delivered?.status).toBe('delivered');
    expect(delivered?.channel).toBe('notification');
    expect(delivered?.usedAi).toBe(false); // Offline local fallback worked!
    expect(adapter.scheduleAtDate).toHaveBeenCalledTimes(1);

    // 3. Max daily intervention cap suppresses a second non-critical event
    const evDone = await h.eventBus.emit({
      type: 'ALL_DAILY_TASKS_COMPLETED',
      entityId: '2026-12-05',
      dedupeKey: 'ALL_DAILY_TASKS_COMPLETED:2026-12-05',
      payload: {},
      createdAt: dayNow.toISOString(),
    });
    const capped = await h.processor.processSingleEvent(evDone.event, bgCtx);
    expect(capped?.status).toBe('suppressed');
    expect(capped?.reason).toContain('Daily intervention cap');
  });

  it('recovers unprocessed events after restart and cancels follow-ups when task completes', async () => {
    const adapter = makeAdapter();
    const h = makeHarness(adapter);
    await runMigrations(h.db);

    const now = new Date('2026-12-05T15:00:00');
    const overdueTask = makeTask({
      id: 't-recover',
      title: 'Pay electricity bill',
      deadline: '2026-12-05T12:00:00',
    });

    // Simulate unprocessed event persisted before app restart
    await h.eventBus.emit({
      type: 'TASK_OVERDUE',
      entityId: overdueTask.id,
      dedupeKey: 'TASK_OVERDUE:t-recover:restart',
      payload: { taskId: overdueTask.id },
      createdAt: now.toISOString(),
    });
    expect(await h.eventBus.listUnprocessedEvents()).toHaveLength(1);

    globalThis.fetch = jest.fn(async () => ({ ok: false, status: 503 })) as unknown as typeof fetch;

    const ctx = h.contextEvaluator.evaluate({
      now,
      isForeground: true,
      isVoiceConversationActive: false,
      tasks: [overdueTask],
      prioritizedTasks: prioritizeTasks([overdueTask], now),
      analytics: computeTaskAnalytics([overdueTask], now),
      recentInteractionCount: 0,
      interventionsTodayCount: 0,
      notificationPreferences: { ...DEFAULT_NOTIFICATION_PREFERENCES, quietHoursEnabled: false },
      proactivePreferences: { ...DEFAULT_PROACTIVE_PREFERENCES, sleepScheduleEnabled: false },
      voicePreferences: DEFAULT_VOICE_PREFERENCES,
    });

    // Recover after restart
    const recovery = await h.processor.recoverUnprocessedEvents(ctx);
    expect(recovery.delivered).toHaveLength(1);
    expect(await h.followUps.listActiveFollowUps()).toHaveLength(1);
    expect(await h.eventBus.listUnprocessedEvents()).toHaveLength(0);

    // Completing task automatically cancels follow-up
    const doneEv = await h.eventBus.emit({
      type: 'TASK_COMPLETED',
      entityId: overdueTask.id,
      dedupeKey: 'TASK_COMPLETED:t-recover',
      payload: { taskId: overdueTask.id },
      createdAt: now.toISOString(),
    });
    await h.processor.processSingleEvent(doneEv.event, ctx);
    expect(await h.followUps.listActiveFollowUps()).toHaveLength(0);
  });

  it('degrades gracefully from Fish Audio failure to notification without fabricating voice success', async () => {
    const adapter = makeAdapter();
    const h = makeHarness(adapter);
    await runMigrations(h.db);

    h.speakMock.mockRejectedValueOnce(new Error('Fish Audio + TTS unavailable'));
    globalThis.fetch = jest.fn(async () => ({ ok: false, status: 503 })) as unknown as typeof fetch;

    const now = new Date('2026-12-05T11:00:00');
    const task = makeTask({ id: 't-failover', priority: 'high' });
    const ctx = h.contextEvaluator.evaluate({
      now,
      isForeground: true,
      isVoiceConversationActive: false,
      tasks: [task],
      prioritizedTasks: prioritizeTasks([task], now),
      analytics: computeTaskAnalytics([task], now),
      recentInteractionCount: 0,
      interventionsTodayCount: 0,
      notificationPreferences: { ...DEFAULT_NOTIFICATION_PREFERENCES, quietHoursEnabled: false },
      proactivePreferences: { ...DEFAULT_PROACTIVE_PREFERENCES, sleepScheduleEnabled: false },
      voicePreferences: DEFAULT_VOICE_PREFERENCES,
    });

    const ev = await h.eventBus.emit({
      type: 'REMINDER_DUE',
      entityId: task.id,
      dedupeKey: 'REMINDER_DUE:t-failover',
      payload: { taskId: task.id },
      createdAt: now.toISOString(),
    });
    const res = await h.processor.processSingleEvent(ev.event, ctx);
    expect(res?.channel).toBe('notification');
    expect(res?.status).toBe('delivered');
    expect(adapter.scheduleAtDate).toHaveBeenCalledTimes(1);
  });

  it('deduplicates Gemini briefing API requests when snapshot digest has not changed', async () => {
    const adapter = makeAdapter();
    const h = makeHarness(adapter);
    await runMigrations(h.db);

    const fetchMock = jest.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        message: 'Good morning! Start with Prepare board update.',
        model: 'gemini-2.5-flash',
      }),
    }));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const now = new Date('2026-12-05T08:15:00');
    const task = makeTask({});
    const ctx = h.contextEvaluator.evaluate({
      now,
      isForeground: true,
      isVoiceConversationActive: false,
      tasks: [task],
      prioritizedTasks: prioritizeTasks([task], now),
      analytics: computeTaskAnalytics([task], now),
      recentInteractionCount: 0,
      interventionsTodayCount: 0,
      notificationPreferences: { ...DEFAULT_NOTIFICATION_PREFERENCES, quietHoursEnabled: false },
      proactivePreferences: { ...DEFAULT_PROACTIVE_PREFERENCES, sleepScheduleEnabled: false },
      voicePreferences: DEFAULT_VOICE_PREFERENCES,
    });

    const first = await h.briefing.compose({
      eventType: 'DAILY_BRIEFING_DUE',
      priority: 'NORMAL',
      reason: 'Morning briefing',
      context: ctx,
      useAiCopy: true,
      focusTask: task,
    });
    const second = await h.briefing.compose({
      eventType: 'DAILY_BRIEFING_DUE',
      priority: 'NORMAL',
      reason: 'Morning briefing',
      context: ctx,
      useAiCopy: true,
      focusTask: task,
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(first.usedAi).toBe(true);
    expect(second.usedAi).toBe(false);
    expect(second.message).toBe(first.message);
  });
});
