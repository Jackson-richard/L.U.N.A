import {
  isValidBackendUrl,
  normalizeBackendBaseUrl,
  setRuntimeBackendUrlOverride,
} from '@/core/config';
import { parseTimeHHMM } from '@/core/dateTime';
import type {
  BackgroundPreferences,
  CognitiveLanguagePreference,
  NotificationPreferences,
  ProactiveCategoryKey,
  ProactivePersonalityIntensity,
  ProactivePreferences,
  ProactiveVoiceVsNotification,
  VoiceExpressionStyle,
  VoicePreferences,
  VoiceRecognitionLocale,
} from '@/core/types';
import { getLunaDatabase, type SqliteExecutor } from '@/database/sqliteClient';

const NOTIFICATION_PREFS_KEY = 'notification_preferences';
const VOICE_PREFS_KEY = 'voice_preferences';
const PROACTIVE_PREFS_KEY = 'proactive_preferences';
const BACKGROUND_PREFS_KEY = 'background_preferences';
const BACKEND_URL_OVERRIDE_KEY = 'backend_url_override';

export const DEFAULT_BACKGROUND_PREFERENCES: BackgroundPreferences = {
  heyLunaEnabled: false,
  backgroundListeningEnabled: false,
  proactiveSpokenRemindersEnabled: false,
  scheduledWorkflowsEnabled: true,
  wakeWordSensitivity: 0.65,
  conversationTimeoutSeconds: 12,
};

export const DEFAULT_PROACTIVE_PREFERENCES: ProactivePreferences = {
  enabled: true,
  spontaneousVoiceEnabled: true,
  sleepScheduleEnabled: true,
  sleepStart: '23:00',
  sleepEnd: '06:30',
  reminderFrequencyMinutes: 60,
  followUpFrequencyMinutes: 90,
  maxDailyInterventions: 8,
  maxFollowUpsPerTask: 2,
  voiceVsNotification: 'balanced',
  personalityIntensity: 'balanced',
  languagePreference: 'auto',
  pausedUntil: null,
  disabledCategories: [],
};

const VALID_VOICE_VS_NOTIF: readonly ProactiveVoiceVsNotification[] = [
  'voice_first',
  'balanced',
  'notification_only',
];
const VALID_PERSONALITY_INTENSITY: readonly ProactivePersonalityIntensity[] = [
  'subtle',
  'balanced',
  'engaged',
];
const VALID_LANGUAGE_PREFS: readonly CognitiveLanguagePreference[] = [
  'auto',
  'en',
  'ta',
  'tanglish',
];
const VALID_PROACTIVE_CATEGORIES: readonly ProactiveCategoryKey[] = [
  'morning_briefing',
  'evening_review',
  'deadline_approaching',
  'task_overdue',
  'multiple_overdue',
  'follow_up',
  'late_night',
  'completion',
];

function sanitizeProactivePreferences(partial: Partial<ProactivePreferences>): ProactivePreferences {
  const merged: ProactivePreferences = {
    ...DEFAULT_PROACTIVE_PREFERENCES,
    ...partial,
  };

  for (const field of ['sleepStart', 'sleepEnd'] as const) {
    try {
      parseTimeHHMM(merged[field]);
    } catch {
      merged[field] = DEFAULT_PROACTIVE_PREFERENCES[field];
    }
  }

  merged.reminderFrequencyMinutes = Number.isFinite(merged.reminderFrequencyMinutes)
    ? Math.round(Math.min(720, Math.max(10, merged.reminderFrequencyMinutes)))
    : DEFAULT_PROACTIVE_PREFERENCES.reminderFrequencyMinutes;

  merged.followUpFrequencyMinutes = Number.isFinite(merged.followUpFrequencyMinutes)
    ? Math.round(Math.min(720, Math.max(15, merged.followUpFrequencyMinutes)))
    : DEFAULT_PROACTIVE_PREFERENCES.followUpFrequencyMinutes;

  merged.maxDailyInterventions = Number.isFinite(merged.maxDailyInterventions)
    ? Math.round(Math.min(25, Math.max(1, merged.maxDailyInterventions)))
    : DEFAULT_PROACTIVE_PREFERENCES.maxDailyInterventions;

  merged.maxFollowUpsPerTask = Number.isFinite(merged.maxFollowUpsPerTask)
    ? Math.round(Math.min(5, Math.max(0, merged.maxFollowUpsPerTask)))
    : DEFAULT_PROACTIVE_PREFERENCES.maxFollowUpsPerTask;

  if (!VALID_VOICE_VS_NOTIF.includes(merged.voiceVsNotification)) {
    merged.voiceVsNotification = 'balanced';
  }
  if (!VALID_PERSONALITY_INTENSITY.includes(merged.personalityIntensity)) {
    merged.personalityIntensity = 'balanced';
  }
  if (!VALID_LANGUAGE_PREFS.includes(merged.languagePreference)) {
    merged.languagePreference = 'auto';
  }

  merged.disabledCategories = Array.isArray(merged.disabledCategories)
    ? merged.disabledCategories.filter((cat) => VALID_PROACTIVE_CATEGORIES.includes(cat))
    : [];

  if (merged.pausedUntil !== null && typeof merged.pausedUntil !== 'string') {
    merged.pausedUntil = null;
  }

  return merged;
}

export const DEFAULT_VOICE_PREFERENCES: VoicePreferences = {
  voiceOutputEnabled: true,
  speechSpeed: 1.0,
  speechVolume: 0,
  expressionStyle: 'natural',
  continuousConversation: false,
  autoListenAfterReply: false,
  // Opt-in only so LUNA never silently substitutes generic Android TTS for FRIDAY.
  offlineFallbackEnabled: false,
  recognitionLocale: 'en-US',
};

const VALID_EXPRESSION_STYLES: readonly VoiceExpressionStyle[] = [
  'natural',
  'encouraging',
  'humorous',
  'serious',
  'calm',
];

const VALID_LOCALES: readonly VoiceRecognitionLocale[] = ['en-US', 'en-IN', 'ta-IN'];

function sanitizeVoicePreferences(partial: Partial<VoicePreferences>): VoicePreferences {
  const merged: VoicePreferences = {
    ...DEFAULT_VOICE_PREFERENCES,
    ...partial,
  };

  if (!Number.isFinite(merged.speechSpeed)) {
    merged.speechSpeed = 1.0;
  } else {
    merged.speechSpeed = Math.round(Math.min(1.5, Math.max(0.7, merged.speechSpeed)) * 100) / 100;
  }

  if (!Number.isFinite(merged.speechVolume)) {
    merged.speechVolume = 0;
  } else {
    merged.speechVolume = Math.round(Math.min(10, Math.max(-10, merged.speechVolume)) * 10) / 10;
  }

  if (!VALID_EXPRESSION_STYLES.includes(merged.expressionStyle)) {
    merged.expressionStyle = 'natural';
  }
  if (!VALID_LOCALES.includes(merged.recognitionLocale)) {
    merged.recognitionLocale = 'en-US';
  }

  return merged;
}

export const DEFAULT_NOTIFICATION_PREFERENCES: NotificationPreferences = {
  remindersEnabled: true,
  deadlineAlertsEnabled: true,
  deadlineLeadMinutes: 60,
  morningBriefingEnabled: true,
  morningBriefingTime: '08:00',
  eveningReviewEnabled: true,
  eveningReviewTime: '20:30',
  quietHoursEnabled: true,
  quietHoursStart: '22:00',
  quietHoursEnd: '07:00',
};

function sanitizePreferences(partial: Partial<NotificationPreferences>): NotificationPreferences {
  const merged: NotificationPreferences = {
    ...DEFAULT_NOTIFICATION_PREFERENCES,
    ...partial,
  };

  // Validate HH:mm strings cleanly, falling back to safe defaults if invalid.
  for (const field of [
    'morningBriefingTime',
    'eveningReviewTime',
    'quietHoursStart',
    'quietHoursEnd',
  ] as const) {
    try {
      parseTimeHHMM(merged[field]);
    } catch {
      merged[field] = DEFAULT_NOTIFICATION_PREFERENCES[field];
    }
  }

  if (!Number.isFinite(merged.deadlineLeadMinutes) || merged.deadlineLeadMinutes < 5) {
    merged.deadlineLeadMinutes = DEFAULT_NOTIFICATION_PREFERENCES.deadlineLeadMinutes;
  }

  return merged;
}

function sanitizeBackgroundPreferences(
  partial: Partial<BackgroundPreferences>,
): BackgroundPreferences {
  const merged: BackgroundPreferences = {
    ...DEFAULT_BACKGROUND_PREFERENCES,
    ...partial,
  };
  merged.wakeWordSensitivity = Number.isFinite(merged.wakeWordSensitivity)
    ? Math.min(0.95, Math.max(0.15, merged.wakeWordSensitivity))
    : DEFAULT_BACKGROUND_PREFERENCES.wakeWordSensitivity;
  merged.conversationTimeoutSeconds = Number.isFinite(merged.conversationTimeoutSeconds)
    ? Math.round(Math.min(30, Math.max(5, merged.conversationTimeoutSeconds)))
    : DEFAULT_BACKGROUND_PREFERENCES.conversationTimeoutSeconds;
  // Background microphone capture can never stay enabled without Hey LUNA enabled.
  if (!merged.heyLunaEnabled) {
    merged.backgroundListeningEnabled = false;
  }
  return merged;
}

export class PreferencesRepository {
  constructor(private readonly getDb: () => Promise<SqliteExecutor> = getLunaDatabase) {}

  async getNotificationPreferences(): Promise<NotificationPreferences> {
    const db = await this.getDb();
    const row = await db.getFirstAsync<{ value_json: string }>(
      'SELECT value_json FROM preferences WHERE key = ?',
      NOTIFICATION_PREFS_KEY,
    );

    if (!row) {
      return { ...DEFAULT_NOTIFICATION_PREFERENCES };
    }

    try {
      const parsed = JSON.parse(row.value_json) as Partial<NotificationPreferences>;
      return sanitizePreferences(parsed);
    } catch {
      return { ...DEFAULT_NOTIFICATION_PREFERENCES };
    }
  }

  async updateNotificationPreferences(
    patch: Partial<NotificationPreferences>,
  ): Promise<NotificationPreferences> {
    const current = await this.getNotificationPreferences();
    const next = sanitizePreferences({ ...current, ...patch });

    // Validate explicit time fields in patch so UI receives clear error if malformed.
    for (const field of [
      'morningBriefingTime',
      'eveningReviewTime',
      'quietHoursStart',
      'quietHoursEnd',
    ] as const) {
      if (patch[field] !== undefined) {
        parseTimeHHMM(patch[field]);
      }
    }

    const db = await this.getDb();
    const now = new Date().toISOString();
    await db.runAsync(
      `INSERT INTO preferences (key, value_json, updated_at)
       VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
      NOTIFICATION_PREFS_KEY,
      JSON.stringify(next),
      now,
    );
    return next;
  }

  async getVoicePreferences(): Promise<VoicePreferences> {
    const db = await this.getDb();
    const row = await db.getFirstAsync<{ value_json: string }>(
      'SELECT value_json FROM preferences WHERE key = ?',
      VOICE_PREFS_KEY,
    );

    if (!row) {
      return { ...DEFAULT_VOICE_PREFERENCES };
    }

    try {
      const parsed = JSON.parse(row.value_json) as Partial<VoicePreferences>;
      return sanitizeVoicePreferences(parsed);
    } catch {
      return { ...DEFAULT_VOICE_PREFERENCES };
    }
  }

  async updateVoicePreferences(patch: Partial<VoicePreferences>): Promise<VoicePreferences> {
    const current = await this.getVoicePreferences();
    const next = sanitizeVoicePreferences({ ...current, ...patch });

    const db = await this.getDb();
    const now = new Date().toISOString();
    await db.runAsync(
      `INSERT INTO preferences (key, value_json, updated_at)
       VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
      VOICE_PREFS_KEY,
      JSON.stringify(next),
      now,
    );
    return next;
  }

  async getProactivePreferences(): Promise<ProactivePreferences> {
    const db = await this.getDb();
    const row = await db.getFirstAsync<{ value_json: string }>(
      'SELECT value_json FROM preferences WHERE key = ?',
      PROACTIVE_PREFS_KEY,
    );

    if (!row) {
      return { ...DEFAULT_PROACTIVE_PREFERENCES };
    }

    try {
      const parsed = JSON.parse(row.value_json) as Partial<ProactivePreferences>;
      return sanitizeProactivePreferences(parsed);
    } catch {
      return { ...DEFAULT_PROACTIVE_PREFERENCES };
    }
  }

  async updateProactivePreferences(
    patch: Partial<ProactivePreferences>,
  ): Promise<ProactivePreferences> {
    const current = await this.getProactivePreferences();
    const next = sanitizeProactivePreferences({ ...current, ...patch });

    for (const field of ['sleepStart', 'sleepEnd'] as const) {
      if (patch[field] !== undefined) {
        parseTimeHHMM(patch[field]);
      }
    }

    const db = await this.getDb();
    const now = new Date().toISOString();
    await db.runAsync(
      `INSERT INTO preferences (key, value_json, updated_at)
       VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
      PROACTIVE_PREFS_KEY,
      JSON.stringify(next),
      now,
    );
    return next;
  }

  async getBackgroundPreferences(): Promise<BackgroundPreferences> {
    const db = await this.getDb();
    const row = await db.getFirstAsync<{ value_json: string }>(
      'SELECT value_json FROM preferences WHERE key = ?',
      BACKGROUND_PREFS_KEY,
    );

    if (!row) {
      return { ...DEFAULT_BACKGROUND_PREFERENCES };
    }

    try {
      const parsed = JSON.parse(row.value_json) as Partial<BackgroundPreferences>;
      return sanitizeBackgroundPreferences(parsed);
    } catch {
      return { ...DEFAULT_BACKGROUND_PREFERENCES };
    }
  }

  async updateBackgroundPreferences(
    patch: Partial<BackgroundPreferences>,
  ): Promise<BackgroundPreferences> {
    const current = await this.getBackgroundPreferences();
    const next = sanitizeBackgroundPreferences({ ...current, ...patch });

    const db = await this.getDb();
    const now = new Date().toISOString();
    await db.runAsync(
      `INSERT INTO preferences (key, value_json, updated_at)
       VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
      BACKGROUND_PREFS_KEY,
      JSON.stringify(next),
      now,
    );
    return next;
  }

  async getCustomBackendUrl(): Promise<string | null> {
    const db = await this.getDb();
    const row = await db.getFirstAsync<{ value_json: string }>(
      'SELECT value_json FROM preferences WHERE key = ?',
      BACKEND_URL_OVERRIDE_KEY,
    );
    if (!row) return null;
    try {
      const parsed = JSON.parse(row.value_json) as { url?: string | null };
      const cleaned = typeof parsed.url === 'string' ? normalizeBackendBaseUrl(parsed.url) : '';
      if (cleaned && isValidBackendUrl(cleaned)) {
        setRuntimeBackendUrlOverride(cleaned);
        return cleaned;
      }
      return null;
    } catch {
      return null;
    }
  }

  async setCustomBackendUrl(rawUrl: string | null): Promise<string | null> {
    const cleaned = rawUrl ? normalizeBackendBaseUrl(rawUrl) : '';
    if (cleaned && !isValidBackendUrl(cleaned)) {
      throw new Error('Server URL must start with http:// or https://.');
    }
    setRuntimeBackendUrlOverride(cleaned || null);
    const db = await this.getDb();
    const now = new Date().toISOString();
    await db.runAsync(
      `INSERT INTO preferences (key, value_json, updated_at)
       VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
      BACKEND_URL_OVERRIDE_KEY,
      JSON.stringify({ url: cleaned || null }),
      now,
    );
    return cleaned || null;
  }
}

export const preferencesRepository = new PreferencesRepository();
