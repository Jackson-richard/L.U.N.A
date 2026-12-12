import { requireOptionalNativeModule, type EventSubscription } from 'expo-modules-core';

export interface SpeechPartialEvent {
  text: string;
}

export interface SpeechFinalEvent {
  text: string;
  confidence?: number | null;
}

export interface SpeechRmsEvent {
  rmsDb: number;
}

export interface SpeechStateEvent {
  state: 'ready' | 'listening' | 'ended';
}

export interface SpeechErrorEvent {
  code: number;
  message: string;
}

export interface OfflineTtsEvent {
  utteranceId: string;
  message?: string;
}

type LunaVoiceEvents = {
  onSpeechPartialResult(event: SpeechPartialEvent): void;
  onSpeechFinalResult(event: SpeechFinalEvent): void;
  onSpeechRmsChanged(event: SpeechRmsEvent): void;
  onSpeechStateChanged(event: SpeechStateEvent): void;
  onSpeechError(event: SpeechErrorEvent): void;
  onOfflineTtsStart(event: OfflineTtsEvent): void;
  onOfflineTtsDone(event: OfflineTtsEvent): void;
  onOfflineTtsError(event: OfflineTtsEvent): void;
};

interface NativeLunaVoiceModule {
  isSpeechRecognitionAvailable(): boolean;
  hasMicrophonePermission(): boolean;
  startListening(languageTag?: string): Promise<boolean>;
  stopListening(): Promise<boolean>;
  cancelListening(): Promise<boolean>;
  speakOffline(text: string, speechRate?: number, languageTag?: string): Promise<string>;
  stopOfflineSpeaking(): Promise<boolean>;
  addListener<K extends keyof LunaVoiceEvents>(
    eventName: K,
    listener: LunaVoiceEvents[K],
  ): EventSubscription;
}

const NativeLunaVoice = requireOptionalNativeModule<NativeLunaVoiceModule>('LunaVoice');

export function isLunaVoiceNativeAvailable(): boolean {
  return NativeLunaVoice !== null;
}

export function isSpeechRecognitionAvailable(): boolean {
  try {
    return NativeLunaVoice?.isSpeechRecognitionAvailable() ?? false;
  } catch {
    return false;
  }
}

export function hasMicrophonePermission(): boolean {
  try {
    return NativeLunaVoice?.hasMicrophonePermission() ?? false;
  } catch {
    return false;
  }
}

export async function startNativeListening(languageTag = 'en-US'): Promise<boolean> {
  if (!NativeLunaVoice) {
    throw new Error('Native Android SpeechRecognizer module is unavailable on this runtime.');
  }
  return NativeLunaVoice.startListening(languageTag);
}

export async function stopNativeListening(): Promise<boolean> {
  if (!NativeLunaVoice) return false;
  return NativeLunaVoice.stopListening();
}

export async function cancelNativeListening(): Promise<boolean> {
  if (!NativeLunaVoice) return false;
  return NativeLunaVoice.cancelListening();
}

export async function speakOfflineTts(
  text: string,
  speechRate = 1.0,
  languageTag = 'en-US',
): Promise<string> {
  if (!NativeLunaVoice) {
    throw new Error('Native Android TextToSpeech module is unavailable on this runtime.');
  }
  return NativeLunaVoice.speakOffline(text, speechRate, languageTag);
}

export async function stopOfflineTts(): Promise<boolean> {
  if (!NativeLunaVoice) return false;
  return NativeLunaVoice.stopOfflineSpeaking();
}

export function addLunaVoiceListener<K extends keyof LunaVoiceEvents>(
  eventName: K,
  listener: LunaVoiceEvents[K],
): EventSubscription | null {
  if (!NativeLunaVoice) return null;
  return NativeLunaVoice.addListener(eventName, listener);
}
