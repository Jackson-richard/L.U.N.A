import { requireOptionalNativeModule, type EventSubscription } from 'expo-modules-core';

export type HandsFreeState =
  | 'DISABLED'
  | 'STANDBY'
  | 'WAKE_WORD_DETECTED'
  | 'LISTENING'
  | 'THINKING'
  | 'SPEAKING'
  | 'INTERRUPTED'
  | 'ERROR'
  | 'PAUSED';

export interface NativeBackgroundStatusReport {
  state: HandsFreeState;
  serviceRunning: boolean;
  lastError: string | null;
  config: {
    heyLunaEnabled: boolean;
    backgroundListeningEnabled: boolean;
    proactiveSpokenRemindersEnabled: boolean;
    scheduledWorkflowsEnabled: boolean;
    sensitivity: number;
    conversationTimeoutSeconds: number;
    activeUserId: string;
  };
  permissions: {
    microphoneGranted: boolean;
    notificationsGranted: boolean;
    exactAlarmPermitted: boolean;
    microphonePrivacyBlocked: boolean;
    sdkInt: number;
  };
  battery: {
    ignoringBatteryOptimizations: boolean;
    powerSaveModeActive: boolean;
    backgroundRestricted: boolean;
    deviceManufacturer: string;
    deviceModel: string;
    guidance: string;
  };
  wakeWord: {
    engine: string;
    wakeWord: string;
    onnxRuntimeAvailable: boolean;
    customModelBundled: boolean;
    featureModelsBundled: boolean;
    modelReady: boolean;
    modelStatus: 'ready' | 'missing_custom_model' | 'onnx_unavailable';
    statusMessage: string;
    threshold: number;
    cooldownMs: number;
    averageInferenceMs: number;
  };
  telemetry: {
    wakeDetectionCount: number;
    falseTriggerSuppressedCount: number;
    conversationTimeoutCount: number;
    lastWakeConfidence: number;
    lastInferenceLatencyMs: number;
    activeFramesProcessed: number;
    persistedAlarmsCount: number;
    workerRunCount: number;
    alarmFireCount: number;
    lastSyncAtMs: number;
    lastRecoveryReason: string | null;
  };
}

export interface BackgroundStateChangedEvent {
  state: HandsFreeState;
  serviceRunning: boolean;
  reason: string;
  lastError?: string | null;
  timestampMs: number;
}

export interface WakeWordDetectedEvent {
  wakeWord: string;
  confidence: number;
  isDiagnostic: boolean;
  timestampMs: number;
}

export interface BackgroundTaskTriggeredEvent {
  source: 'work_manager' | 'alarm_manager';
  id?: string;
  kind: string;
  targetId?: string;
  title?: string;
  body?: string;
  reason?: string;
  triggeredAtMs: number;
}

export interface PermissionErrorEvent {
  permission: string;
  message: string;
}

type LunaBackgroundEvents = {
  onBackgroundStateChanged(event: BackgroundStateChangedEvent): void;
  onWakeWordDetected(event: WakeWordDetectedEvent): void;
  onBackgroundSpeechRequest(event: Record<string, unknown>): void;
  onBackgroundTaskTriggered(event: BackgroundTaskTriggeredEvent): void;
  onBackgroundHealthChanged(event: Record<string, unknown>): void;
  onPermissionError(event: PermissionErrorEvent): void;
};

interface NativeLunaBackgroundModule {
  getBackgroundStatus(): Promise<NativeBackgroundStatusReport>;
  updateConfiguration(params: Record<string, unknown>): Promise<NativeBackgroundStatusReport>;
  startBackgroundListening(): Promise<{ started: boolean; reason: string }>;
  stopBackgroundListening(reason?: string): Promise<boolean>;
  setConversationState(stateWire: HandsFreeState, reason?: string): Promise<boolean>;
  triggerDiagnosticWakeTurn(): Promise<boolean>;
  scheduleBackgroundAlarm(params: {
    id: string;
    kind: string;
    targetId: string;
    title: string;
    body: string;
    triggerAtMs: number;
    requiresNetwork?: boolean;
  }): Promise<{ scheduled: boolean; usedExactAlarm: boolean; triggerAtMs: number; id: string }>;
  cancelBackgroundAlarm(id: string): Promise<boolean>;
  enqueueImmediateSync(reason?: string, requiresNetwork?: boolean): Promise<boolean>;
  stopAllBackgroundActivity(reason?: string): Promise<NativeBackgroundStatusReport>;
  consumePendingTrigger(): Promise<Record<string, unknown> | null>;
  openBatteryOptimizationSettings(): Promise<boolean>;
  openExactAlarmSettings(): Promise<boolean>;
  openAppPermissionSettings(): Promise<boolean>;
  addListener<K extends keyof LunaBackgroundEvents>(
    eventName: K,
    listener: LunaBackgroundEvents[K],
  ): EventSubscription;
}

const NativeLunaBackground =
  requireOptionalNativeModule<NativeLunaBackgroundModule>('LunaBackground');

export function isLunaBackgroundNativeAvailable(): boolean {
  return NativeLunaBackground !== null;
}

export function getFallbackStatusReport(): NativeBackgroundStatusReport {
  return {
    state: 'DISABLED',
    serviceRunning: false,
    lastError: null,
    config: {
      heyLunaEnabled: false,
      backgroundListeningEnabled: false,
      proactiveSpokenRemindersEnabled: false,
      scheduledWorkflowsEnabled: true,
      sensitivity: 0.65,
      conversationTimeoutSeconds: 12,
      activeUserId: 'guest',
    },
    permissions: {
      microphoneGranted: false,
      notificationsGranted: false,
      exactAlarmPermitted: false,
      microphonePrivacyBlocked: false,
      sdkInt: 0,
    },
    battery: {
      ignoringBatteryOptimizations: false,
      powerSaveModeActive: false,
      backgroundRestricted: false,
      deviceManufacturer: 'Non-Android',
      deviceModel: 'Web/Test Runtime',
      guidance: 'Native Android background service is unavailable outside Android builds.',
    },
    wakeWord: {
      engine: 'onnxruntime-openwakeword',
      wakeWord: 'Hey LUNA',
      onnxRuntimeAvailable: false,
      customModelBundled: false,
      featureModelsBundled: false,
      modelReady: false,
      modelStatus: 'onnx_unavailable',
      statusMessage: 'Native Android ONNX runtime is active only on Android builds.',
      threshold: 0.59,
      cooldownMs: 3500,
      averageInferenceMs: 0,
    },
    telemetry: {
      wakeDetectionCount: 0,
      falseTriggerSuppressedCount: 0,
      conversationTimeoutCount: 0,
      lastWakeConfidence: 0,
      lastInferenceLatencyMs: 0,
      activeFramesProcessed: 0,
      persistedAlarmsCount: 0,
      workerRunCount: 0,
      alarmFireCount: 0,
      lastSyncAtMs: 0,
      lastRecoveryReason: null,
    },
  };
}

export async function getBackgroundStatus(): Promise<NativeBackgroundStatusReport> {
  if (!NativeLunaBackground) return getFallbackStatusReport();
  return NativeLunaBackground.getBackgroundStatus();
}

export async function updateNativeBackgroundConfiguration(
  params: Record<string, unknown>,
): Promise<NativeBackgroundStatusReport> {
  if (!NativeLunaBackground) return getFallbackStatusReport();
  return NativeLunaBackground.updateConfiguration(params);
}

export async function startNativeBackgroundListening(): Promise<{
  started: boolean;
  reason: string;
}> {
  if (!NativeLunaBackground) {
    return {
      started: false,
      reason: 'Native Android background module is unavailable on this runtime.',
    };
  }
  return NativeLunaBackground.startBackgroundListening();
}

export async function stopNativeBackgroundListening(reason?: string): Promise<boolean> {
  if (!NativeLunaBackground) return true;
  return NativeLunaBackground.stopBackgroundListening(reason);
}

export async function setNativeConversationState(
  stateWire: HandsFreeState,
  reason?: string,
): Promise<boolean> {
  if (!NativeLunaBackground) return true;
  return NativeLunaBackground.setConversationState(stateWire, reason);
}

export async function triggerDiagnosticWakeTurn(): Promise<boolean> {
  if (!NativeLunaBackground) return false;
  return NativeLunaBackground.triggerDiagnosticWakeTurn();
}

export async function scheduleNativeBackgroundAlarm(params: {
  id: string;
  kind: string;
  targetId: string;
  title: string;
  body: string;
  triggerAtMs: number;
  requiresNetwork?: boolean;
}): Promise<{ scheduled: boolean; usedExactAlarm: boolean; triggerAtMs: number; id: string }> {
  if (!NativeLunaBackground) {
    return {
      scheduled: false,
      usedExactAlarm: false,
      triggerAtMs: params.triggerAtMs,
      id: params.id,
    };
  }
  return NativeLunaBackground.scheduleBackgroundAlarm(params);
}

export async function cancelNativeBackgroundAlarm(id: string): Promise<boolean> {
  if (!NativeLunaBackground) return true;
  return NativeLunaBackground.cancelBackgroundAlarm(id);
}

export async function enqueueNativeImmediateSync(
  reason?: string,
  requiresNetwork?: boolean,
): Promise<boolean> {
  if (!NativeLunaBackground) return false;
  return NativeLunaBackground.enqueueImmediateSync(reason, requiresNetwork);
}

export async function stopAllNativeBackgroundActivity(
  reason?: string,
): Promise<NativeBackgroundStatusReport> {
  if (!NativeLunaBackground) return getFallbackStatusReport();
  return NativeLunaBackground.stopAllBackgroundActivity(reason);
}

export async function consumePendingNativeTrigger(): Promise<Record<string, unknown> | null> {
  if (!NativeLunaBackground) return null;
  return NativeLunaBackground.consumePendingTrigger();
}

export async function openBatteryOptimizationSettings(): Promise<boolean> {
  if (!NativeLunaBackground) return false;
  return NativeLunaBackground.openBatteryOptimizationSettings();
}

export async function openExactAlarmSettings(): Promise<boolean> {
  if (!NativeLunaBackground) return false;
  return NativeLunaBackground.openExactAlarmSettings();
}

export async function openAppPermissionSettings(): Promise<boolean> {
  if (!NativeLunaBackground) return false;
  return NativeLunaBackground.openAppPermissionSettings();
}

export function addLunaBackgroundListener<K extends keyof LunaBackgroundEvents>(
  eventName: K,
  listener: LunaBackgroundEvents[K],
): EventSubscription {
  if (!NativeLunaBackground) {
    return { remove: () => undefined } as EventSubscription;
  }
  return NativeLunaBackground.addListener(eventName, listener);
}
