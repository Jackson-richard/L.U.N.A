import {
  getRecordingPermissionsAsync,
  requestRecordingPermissionsAsync,
  setAudioModeAsync,
} from 'expo-audio';
import {
  addLunaVoiceListener,
  cancelNativeListening,
  hasMicrophonePermission,
  isLunaVoiceNativeAvailable,
  isSpeechRecognitionAvailable,
  speakOfflineTts,
  startNativeListening,
  stopNativeListening,
  stopOfflineTts,
} from '../../../modules/luna-voice';

export async function getMicrophonePermissionStatus(): Promise<boolean> {
  if (hasMicrophonePermission()) {
    return true;
  }
  try {
    const res = await getRecordingPermissionsAsync();
    return Boolean(res.granted);
  } catch {
    return false;
  }
}

export async function ensureMicrophonePermission(): Promise<boolean> {
  const already = await getMicrophonePermissionStatus();
  if (already) {
    return true;
  }
  try {
    const res = await requestRecordingPermissionsAsync();
    return Boolean(res.granted);
  } catch {
    return false;
  }
}

export async function configurePlaybackAudioMode(): Promise<void> {
  try {
    await setAudioModeAsync({
      playsInSilentMode: true,
      allowsRecording: false,
      interruptionMode: 'duckOthers',
    });
  } catch {
    // Ignore audio-mode errors on non-native runtimes.
  }
}

export const voiceNativeBridge = {
  isLunaVoiceNativeAvailable,
  isSpeechRecognitionAvailable,
  hasMicrophonePermission,
  getMicrophonePermissionStatus,
  ensureMicrophonePermission,
  configurePlaybackAudioMode,
  startListening: startNativeListening,
  stopListening: stopNativeListening,
  cancelListening: cancelNativeListening,
  speakOffline: speakOfflineTts,
  stopOfflineSpeaking: stopOfflineTts,
  addListener: addLunaVoiceListener,
};
