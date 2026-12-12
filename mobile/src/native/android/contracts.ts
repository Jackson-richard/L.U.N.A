/**
 * Phase 1 typed contracts for future Kotlin native Android modules.
 * Native Kotlin implementations (SpeechRecognizer, Android TTS, WorkManager,
 * AlarmManager) will be bridged via Expo Modules API in Phase 2+.
 */

export interface NativeSpeechRecognizerContract {
  isAvailable(): Promise<boolean>;
  startListening(locale: string): Promise<void>;
  stopListening(): Promise<void>;
}

export interface NativeTtsContract {
  speak(text: string, options?: { rate?: number; pitch?: number }): Promise<void>;
  stop(): Promise<void>;
}

export interface NativeAlarmSchedulerContract {
  scheduleExactReminder(reminderId: string, triggerAtIso: string, title: string): Promise<void>;
  cancelReminder(reminderId: string): Promise<void>;
}

export interface NativeBackgroundWorkerContract {
  enqueuePeriodicSync(intervalMinutes: number): Promise<void>;
  cancelPeriodicSync(): Promise<void>;
}

export const ANDROID_NATIVE_MODULES_STATUS = {
  implementedInPhase1: false,
  plannedModules: [
    'LunaSpeechRecognizerModule (Kotlin / android.speech.SpeechRecognizer)',
    'LunaTtsModule (Kotlin / android.speech.tts.TextToSpeech)',
    'LunaAlarmModule (Kotlin / android.app.AlarmManager)',
    'LunaWorkManagerModule (Kotlin / androidx.work.WorkManager)',
  ],
} as const;
