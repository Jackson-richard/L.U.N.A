import type {
  InterventionPriority,
  LunaEventType,
  ProactiveCategoryKey,
  ProactiveContextState,
  ProactiveDeliveryChannel,
} from '@/core/types';
import type { CooldownManager } from './cooldownManager';
import type { ProactiveHistoryRepository } from './proactiveHistoryRepository';

export interface InterventionCandidate {
  eventId?: string | null;
  eventType: LunaEventType;
  category: ProactiveCategoryKey;
  priority: InterventionPriority;
  taskId?: string | null;
  dedupeKey: string;
  cooldownKey: string;
  reason: string;
  expiresAt?: string | null;
  manualTrigger?: boolean;
}

export interface InterventionDecision {
  approved: boolean;
  channel: ProactiveDeliveryChannel;
  useAiCopy: boolean;
  suppressReason?: string;
}

export class InterventionPolicy {
  constructor(
    private readonly cooldowns: CooldownManager,
    private readonly history: ProactiveHistoryRepository,
  ) {}

  async evaluate(
    candidate: InterventionCandidate,
    context: ProactiveContextState,
  ): Promise<InterventionDecision> {
    const prefs = context.proactivePreferences;

    if (!prefs.enabled && !candidate.manualTrigger) {
      return {
        approved: false,
        channel: 'none',
        useAiCopy: false,
        suppressReason: 'Proactive intelligence is disabled by user preference.',
      };
    }

    if (prefs.pausedUntil && !candidate.manualTrigger) {
      const pausedMs = new Date(prefs.pausedUntil).getTime();
      if (!Number.isNaN(pausedMs) && pausedMs > context.now.getTime()) {
        return {
          approved: false,
          channel: 'none',
          useAiCopy: false,
          suppressReason: `Proactive interactions paused until ${prefs.pausedUntil}.`,
        };
      }
    }

    if (prefs.disabledCategories.includes(candidate.category) && !candidate.manualTrigger) {
      return {
        approved: false,
        channel: 'none',
        useAiCopy: false,
        suppressReason: `Category "${candidate.category}" was muted by user.`,
      };
    }

    if (candidate.expiresAt && !candidate.manualTrigger) {
      const expiresMs = new Date(candidate.expiresAt).getTime();
      if (!Number.isNaN(expiresMs) && expiresMs <= context.now.getTime()) {
        return {
          approved: false,
          channel: 'none',
          useAiCopy: false,
          suppressReason: 'Intervention expired before delivery.',
        };
      }
    }

    if (!candidate.manualTrigger && (await this.history.hasDedupeKey(candidate.dedupeKey))) {
      return {
        approved: false,
        channel: 'none',
        useAiCopy: false,
        suppressReason: 'Duplicate intervention suppressed.',
      };
    }

    if (
      !candidate.manualTrigger &&
      (await this.cooldowns.isCoolingDown(candidate.cooldownKey, context.now))
    ) {
      return {
        approved: false,
        channel: 'none',
        useAiCopy: false,
        suppressReason: `Cooldown active for ${candidate.cooldownKey}.`,
      };
    }

    const dailyCount = await this.cooldowns.getDailyDeliveredCount(context.now);
    const exceedsCap = dailyCount >= prefs.maxDailyInterventions;
    if (!candidate.manualTrigger && exceedsCap && candidate.priority !== 'CRITICAL') {
      return {
        approved: false,
        channel: 'none',
        useAiCopy: false,
        suppressReason: `Daily intervention cap (${prefs.maxDailyInterventions}) reached.`,
      };
    }

    const quietRestricted = context.withinQuietHours || context.withinSleepSchedule;
    if (quietRestricted && !candidate.manualTrigger && candidate.priority !== 'CRITICAL') {
      return {
        approved: false,
        channel: 'none',
        useAiCopy: false,
        suppressReason: context.withinSleepSchedule
          ? 'Suppressed during user-defined sleep schedule.'
          : 'Suppressed during quiet hours.',
      };
    }

    const canSpeak =
      context.isForeground &&
      !context.isVoiceConversationActive &&
      prefs.spontaneousVoiceEnabled &&
      context.voicePreferences.voiceOutputEnabled &&
      prefs.voiceVsNotification !== 'notification_only' &&
      !quietRestricted;

    let channel: ProactiveDeliveryChannel;
    if (canSpeak && (prefs.voiceVsNotification === 'voice_first' || candidate.manualTrigger)) {
      channel = 'voice';
    } else if (canSpeak && candidate.priority !== 'LOW') {
      channel = 'voice';
    } else if (!context.isForeground) {
      channel = 'notification';
    } else if (prefs.voiceVsNotification === 'notification_only') {
      channel = context.notificationPreferences.remindersEnabled ? 'notification' : 'in_app';
    } else {
      channel = 'in_app';
    }

    const useAiCopy =
      candidate.manualTrigger === true ||
      candidate.eventType === 'DAILY_BRIEFING_DUE' ||
      candidate.eventType === 'DAILY_REVIEW_DUE' ||
      candidate.priority === 'HIGH' ||
      candidate.priority === 'CRITICAL' ||
      prefs.personalityIntensity === 'engaged';

    return {
      approved: true,
      channel,
      useAiCopy,
    };
  }
}
