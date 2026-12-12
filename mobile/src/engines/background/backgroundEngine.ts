import { addNotificationResponseReceivedListener } from 'expo-notifications';

import { logger } from '@/core/logger';
import type {
  BackgroundPreferences,
  EngineModule,
  NotificationPreferences,
} from '@/core/types';
import { authService } from '@/engines/auth/authService';
import { domainEventBus } from '@/engines/events/eventBus';
import { preferencesRepository } from '@/engines/preferences/preferencesRepository';
import { taskEngine } from '@/engines/task/taskEngine';
import { voiceNativeBridge } from '@/native/android/voiceNative';
import {
  backgroundNativeBridge,
  type NativeBackgroundStatusReport,
} from '@/native/android/backgroundNative';
import {
  handsFreeCoordinator,
  type HandsFreeTurnResult,
} from './handsFreeCoordinator';
import {
  NOTIFICATION_ACTION_COMPLETE,
  NOTIFICATION_ACTION_SNOOZE_15M,
  reminderScheduler,
} from './reminderScheduler';

export interface IBackgroundEngine extends EngineModule {
  initialize(onTasksChanged?: () => Promise<void> | void): Promise<() => void>;
  syncNotificationPreferences(prefs: NotificationPreferences): Promise<void>;
  getNotificationPermissionStatus(): Promise<'granted' | 'denied' | 'undetermined'>;
  requestNotificationPermissions(): Promise<'granted' | 'denied' | 'undetermined'>;
  getBackgroundPreferences(): Promise<BackgroundPreferences>;
  updateBackgroundPreferences(
    patch: Partial<BackgroundPreferences>,
  ): Promise<{ preferences: BackgroundPreferences; status: NativeBackgroundStatusReport; started?: boolean }>;
  getHealthReport(): Promise<NativeBackgroundStatusReport>;
  startBackgroundListening(): Promise<{ started: boolean; reason: string }>;
  stopBackgroundListening(reason?: string): Promise<boolean>;
  stopAllBackgroundActivity(reason?: string): Promise<NativeBackgroundStatusReport>;
  triggerDiagnosticWakeTurn(): Promise<HandsFreeTurnResult>;
  enqueueDeferredSync(reason?: string, requiresNetwork?: boolean): Promise<boolean>;
  subscribeStatus(listener: (report: NativeBackgroundStatusReport) => void): () => void;
}

class Phase8BackgroundEngine implements IBackgroundEngine {
  readonly id = 'background' as const;
  readonly name = 'Background Engine';
  readonly readiness = 'active_local' as const;
  readonly summary =
    'Permitted Android Foreground Service, ONNX Runtime wake-word standby, WorkManager sync, and AlarmManager persistence.';

  private readonly statusListeners = new Set<(report: NativeBackgroundStatusReport) => void>();
  private lastUserId: string | null = null;

  subscribeStatus(listener: (report: NativeBackgroundStatusReport) => void): () => void {
    this.statusListeners.add(listener);
    return () => {
      this.statusListeners.delete(listener);
    };
  }

  private async notifyStatusListeners(): Promise<void> {
    const report = await this.getHealthReport();
    for (const listener of this.statusListeners) {
      try {
        listener(report);
      } catch {
        // isolate subscriber errors
      }
    }
  }

  async initialize(onTasksChanged?: () => Promise<void> | void): Promise<() => void> {
    await reminderScheduler.initialize();
    const [notifPrefs, bgPrefs, session] = await Promise.all([
      preferencesRepository.getNotificationPreferences(),
      preferencesRepository.getBackgroundPreferences(),
      authService.getSession().catch(() => null),
    ]);
    this.lastUserId = session?.userId ?? null;

    await reminderScheduler.syncDailyRitualSchedules(notifPrefs);
    await backgroundNativeBridge.updateConfiguration({
      ...bgPrefs,
      sensitivity: bgPrefs.wakeWordSensitivity,
      activeUserId: session?.userId ?? 'guest',
    });

    const pending = await backgroundNativeBridge.consumePendingTrigger().catch(() => null);
    if (pending && pending.eventName === 'onBackgroundTaskTriggered') {
      await domainEventBus.emit({
        type: 'BACKGROUND_SYNC_TRIGGERED',
        dedupeKey: `BG_PENDING:${String(pending.queuedAtMs ?? Date.now())}`,
        payload: pending,
      });
    }

    const responseSubscription = addNotificationResponseReceivedListener(async (response) => {
      const actionId = response.actionIdentifier;
      const data = response.notification.request.content.data as { taskId?: unknown } | undefined;
      const taskId = typeof data?.taskId === 'string' ? data.taskId : null;
      if (!taskId) {
        return;
      }

      try {
        if (actionId === NOTIFICATION_ACTION_COMPLETE) {
          await taskEngine.toggleTaskCompletion(taskId);
          await onTasksChanged?.();
        } else if (actionId === NOTIFICATION_ACTION_SNOOZE_15M) {
          await taskEngine.snoozeTaskReminder(taskId, 15);
          await onTasksChanged?.();
        }
      } catch (err) {
        logger.warn('BackgroundEngine', 'Failed to handle notification action', {
          actionId,
          taskId,
          message: err instanceof Error ? err.message : String(err),
        });
      }
    });

    const wakeSub = backgroundNativeBridge.addListener('onWakeWordDetected', (evt) => {
      void handsFreeCoordinator.handleWakeWordDetected(evt, onTasksChanged).then(() => {
        void this.notifyStatusListeners();
      });
    });

    const taskSub = backgroundNativeBridge.addListener('onBackgroundTaskTriggered', (evt) => {
      void (async () => {
        await domainEventBus.emit({
          type: 'BACKGROUND_SYNC_TRIGGERED',
          entityId: evt.targetId ?? null,
          dedupeKey: `BG_TASK:${evt.source}:${evt.id ?? evt.kind}:${evt.triggeredAtMs}`,
          payload: {
            source: evt.source,
            kind: evt.kind,
            title: evt.title ?? null,
            reason: evt.reason ?? null,
          },
        });
        if (evt.kind === 'reminder' && evt.title) {
          await handsFreeCoordinator.speakReminderSafely(evt.title);
        }
        await onTasksChanged?.();
        await this.notifyStatusListeners();
      })();
    });

    const stateSub = backgroundNativeBridge.addListener('onBackgroundStateChanged', () => {
      void this.notifyStatusListeners();
    });

    const permSub = backgroundNativeBridge.addListener('onPermissionError', (evt) => {
      logger.warn('BackgroundEngine', 'Native background permission alert', {
        permission: evt.permission,
        message: evt.message,
      });
      void this.notifyStatusListeners();
    });

    // Account logout security invariant: immediately halt background microphone capture & clear account alarms
    const unsubAuth = authService.subscribe((nextSession) => {
      const nextUid = nextSession?.userId ?? null;
      if (this.lastUserId && !nextUid) {
        void this.stopAllBackgroundActivity('account_logout');
      }
      this.lastUserId = nextUid;
    });

    return () => {
      responseSubscription.remove();
      wakeSub.remove();
      taskSub.remove();
      stateSub.remove();
      permSub.remove();
      unsubAuth();
      handsFreeCoordinator.dispose();
    };
  }

  async syncNotificationPreferences(prefs: NotificationPreferences): Promise<void> {
    await reminderScheduler.syncDailyRitualSchedules(prefs);
  }

  async getNotificationPermissionStatus(): Promise<'granted' | 'denied' | 'undetermined'> {
    return reminderScheduler.getPermissionStatus();
  }

  async requestNotificationPermissions(): Promise<'granted' | 'denied' | 'undetermined'> {
    return reminderScheduler.requestPermissions();
  }

  async getBackgroundPreferences(): Promise<BackgroundPreferences> {
    return preferencesRepository.getBackgroundPreferences();
  }

  async updateBackgroundPreferences(
    patch: Partial<BackgroundPreferences>,
  ): Promise<{
    preferences: BackgroundPreferences;
    status: NativeBackgroundStatusReport;
    started?: boolean;
  }> {
    const next = await preferencesRepository.updateBackgroundPreferences(patch);
    const session = await authService.getSession().catch(() => null);
    let started: boolean | undefined;

    if (next.backgroundListeningEnabled && next.heyLunaEnabled) {
      const micGranted = await voiceNativeBridge.ensureMicrophonePermission();
      await this.requestNotificationPermissions();
      if (!micGranted) {
        const disabled = await preferencesRepository.updateBackgroundPreferences({
          backgroundListeningEnabled: false,
        });
        const status = await backgroundNativeBridge.updateConfiguration({
          ...disabled,
          sensitivity: disabled.wakeWordSensitivity,
          activeUserId: session?.userId ?? 'guest',
        });
        await this.notifyStatusListeners();
        return { preferences: disabled, status, started: false };
      }
    }

    const status = await backgroundNativeBridge.updateConfiguration({
      ...next,
      sensitivity: next.wakeWordSensitivity,
      activeUserId: session?.userId ?? 'guest',
    });

    if (next.backgroundListeningEnabled && next.heyLunaEnabled) {
      const startRes = await backgroundNativeBridge.startListening();
      started = startRes.started;
    } else if (patch.backgroundListeningEnabled === false || patch.heyLunaEnabled === false) {
      await handsFreeCoordinator.interruptActiveTurn().catch(() => undefined);
      await backgroundNativeBridge.stopListening('preferences_toggled_off');
      started = false;
    }

    const refreshed = await this.getHealthReport();
    await this.notifyStatusListeners();
    return { preferences: next, status: refreshed ?? status, started };
  }

  async getHealthReport(): Promise<NativeBackgroundStatusReport> {
    return backgroundNativeBridge.getStatus();
  }

  async startBackgroundListening(): Promise<{ started: boolean; reason: string }> {
    const prefs = await this.getBackgroundPreferences();
    if (!prefs.heyLunaEnabled || !prefs.backgroundListeningEnabled) {
      return {
        started: false,
        reason: 'Enable Hey LUNA & Background Listening first.',
      };
    }
    const micGranted = await voiceNativeBridge.ensureMicrophonePermission();
    if (!micGranted) {
      return {
        started: false,
        reason: 'Microphone permission denied.',
      };
    }
    const res = await backgroundNativeBridge.startListening();
    await this.notifyStatusListeners();
    return res;
  }

  async stopBackgroundListening(reason = 'user_stopped'): Promise<boolean> {
    await preferencesRepository.updateBackgroundPreferences({
      backgroundListeningEnabled: false,
    });
    await handsFreeCoordinator.interruptActiveTurn().catch(() => undefined);
    const ok = await backgroundNativeBridge.stopListening(reason);
    await this.notifyStatusListeners();
    return ok;
  }

  async stopAllBackgroundActivity(reason = 'emergency_stop'): Promise<NativeBackgroundStatusReport> {
    await preferencesRepository.updateBackgroundPreferences({
      heyLunaEnabled: false,
      backgroundListeningEnabled: false,
      proactiveSpokenRemindersEnabled: false,
      scheduledWorkflowsEnabled: false,
    });
    handsFreeCoordinator.dispose();
    const status = await backgroundNativeBridge.stopAllActivity(reason);
    await this.notifyStatusListeners();
    return status;
  }

  async triggerDiagnosticWakeTurn(): Promise<HandsFreeTurnResult> {
    await backgroundNativeBridge.triggerDiagnosticWake();
    const res = await handsFreeCoordinator.handleWakeWordDetected({
      wakeWord: 'Hey LUNA',
      confidence: 0.95,
      isDiagnostic: true,
      timestampMs: Date.now(),
    });
    await this.notifyStatusListeners();
    return res;
  }

  async enqueueDeferredSync(reason = 'manual_sync', requiresNetwork = false): Promise<boolean> {
    return backgroundNativeBridge.enqueueImmediateSync(reason, requiresNetwork);
  }
}

export const backgroundEngine: IBackgroundEngine = new Phase8BackgroundEngine();
