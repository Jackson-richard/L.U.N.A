import React, { useEffect, useState } from 'react';
import { AppState, Pressable, Share, StyleSheet, Switch, Text, TextInput, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';

import { isWithinQuietHours } from '@/core/dateTime';
import type {
  CognitiveLanguagePreference,
  MemoryPrivacyPreferences,
  ProactivePersonalityIntensity,
  ProactiveVoiceVsNotification,
  VoiceExpressionStyle,
  VoiceRecognitionLocale,
} from '@/core/types';
import {
  GlowButton,
  Palette,
  Radii,
  ScreenContainer,
  Spacing,
  StatusBadge,
  SurfaceCard,
  Typography,
} from '@/design';
import { memoryEngine } from '@/engines/memory/memoryEngine';
import { DEFAULT_MEMORY_PRIVACY_PREFERENCES } from '@/engines/memory/privacyClient';
import { voiceEngine } from '@/engines/voice/voiceEngine';
import { AccountAuthCard } from '@/features/auth/AccountAuthCard';
import { useTasks } from '@/features/tasks/TasksContext';
import { voiceNativeBridge } from '@/native/android/voiceNative';
import { BackgroundSettingsCard } from './BackgroundSettingsCard';
import { DiagnosticsCard } from './DiagnosticsCard';

const LEAD_MINUTES_OPTIONS = [15, 30, 60, 120];
const MORNING_PRESETS = ['07:00', '08:00', '09:00'];
const EVENING_PRESETS = ['19:30', '20:30', '21:30'];
const QUIET_PRESETS = [
  { label: '22:00 – 07:00', start: '22:00', end: '07:00' },
  { label: '23:00 – 07:00', start: '23:00', end: '07:00' },
  { label: '21:30 – 06:30', start: '21:30', end: '06:30' },
];

const SPEECH_SPEED_PRESETS = [0.85, 1.0, 1.15, 1.3] as const;
const EXPRESSION_STYLES: readonly VoiceExpressionStyle[] = [
  'natural',
  'encouraging',
  'humorous',
  'serious',
  'calm',
];
const RECOGNITION_LOCALES: readonly { id: VoiceRecognitionLocale; label: string }[] = [
  { id: 'en-US', label: 'English (US)' },
  { id: 'en-IN', label: 'English (IN)' },
  { id: 'ta-IN', label: 'Tamil (ta-IN)' },
];

const PROACTIVE_DELIVERY_MODES: readonly { id: ProactiveVoiceVsNotification; label: string }[] = [
  { id: 'voice_first', label: 'Voice First' },
  { id: 'balanced', label: 'Balanced' },
  { id: 'notification_only', label: 'Notifications Only' },
];
const PROACTIVE_INTENSITIES: readonly ProactivePersonalityIntensity[] = [
  'subtle',
  'balanced',
  'engaged',
];
const PROACTIVE_LANGUAGES: readonly { id: CognitiveLanguagePreference; label: string }[] = [
  { id: 'auto', label: 'Auto' },
  { id: 'en', label: 'English' },
  { id: 'ta', label: 'Tamil' },
  { id: 'tanglish', label: 'Tanglish' },
];
const DAILY_INTERVENTION_CAPS = [4, 8, 12] as const;
const FREQUENCY_OPTIONS = [30, 60, 90, 120] as const;

const RETENTION_OPTIONS: readonly { label: string; days: number | null }[] = [
  { label: 'Forever', days: null },
  { label: '30 days', days: 30 },
  { label: '90 days', days: 90 },
  { label: '1 year', days: 365 },
];

export function SettingsScreen() {
  const {
    preferences,
    voicePreferences,
    proactivePreferences,
    notificationPermission,
    updatePreferences,
    updateVoicePreferences,
    updateProactivePreferences,
    requestNotificationPermissions,
  } = useTasks();

  const [morningDraftOverride, setMorningDraftOverride] = useState<string | null>(null);
  const [eveningDraftOverride, setEveningDraftOverride] = useState<string | null>(null);
  const [quietStartOverride, setQuietStartOverride] = useState<string | null>(null);
  const [quietEndOverride, setQuietEndOverride] = useState<string | null>(null);
  const [sleepStartOverride, setSleepStartOverride] = useState<string | null>(null);
  const [sleepEndOverride, setSleepEndOverride] = useState<string | null>(null);
  const [prefsError, setPrefsError] = useState<string | null>(null);
  const [micGranted, setMicGranted] = useState<boolean>(false);
  const [previewStatus, setPreviewStatus] = useState<string | null>(null);
  const [previewLoading, setPreviewLoading] = useState<boolean>(false);
  const [checkTimeMs, setCheckTimeMs] = useState<number>(() => Date.now());
  const [memoryPrefs, setMemoryPrefs] = useState<MemoryPrivacyPreferences>(
    DEFAULT_MEMORY_PRIVACY_PREFERENCES,
  );
  const [confirmWipe, setConfirmWipe] = useState(false);
  const [memoryStatusNote, setMemoryStatusNote] = useState<string | null>(null);

  const morningDraft = morningDraftOverride ?? preferences.morningBriefingTime;
  const eveningDraft = eveningDraftOverride ?? preferences.eveningReviewTime;
  const quietStartDraft = quietStartOverride ?? preferences.quietHoursStart;
  const quietEndDraft = quietEndOverride ?? preferences.quietHoursEnd;
  const sleepStartDraft = sleepStartOverride ?? proactivePreferences.sleepStart;
  const sleepEndDraft = sleepEndOverride ?? proactivePreferences.sleepEnd;

  const isProactivePaused = Boolean(
    proactivePreferences.pausedUntil &&
      new Date(proactivePreferences.pausedUntil).getTime() > checkTimeMs,
  );

  useEffect(() => {
    void voiceNativeBridge.getMicrophonePermissionStatus().then(setMicGranted);
    void memoryEngine.getPrivacyPreferences().then(setMemoryPrefs);
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') {
        void voiceNativeBridge.getMicrophonePermissionStatus().then(setMicGranted);
      } else if (state === 'background') {
        void voiceEngine.interrupt();
      }
    });
    return () => {
      sub.remove();
      void voiceEngine.interrupt();
    };
  }, []);

  const quietActiveNow = isWithinQuietHours(new Date(), preferences);

  const applyPrefsUpdate = async (patch: Parameters<typeof updatePreferences>[0]) => {
    try {
      setPrefsError(null);
      await updatePreferences(patch);
    } catch (err) {
      setPrefsError(err instanceof Error ? err.message : 'Unable to save preference.');
    }
  };

  const handleRequestMicPermission = async () => {
    const granted = await voiceNativeBridge.ensureMicrophonePermission();
    setMicGranted(granted);
  };

  const handlePreviewVoice = async () => {
    if (previewLoading) return;
    setPreviewLoading(true);
    setPreviewStatus('Synthesizing FRIDAY voice preview via Fish Audio...');
    try {
      const outcome = await voiceEngine.speakText(
        "Hey there, I'm LUNA. Ready whenever you want to talk through your day.",
        voicePreferences,
        { preview: true },
      );
      const telemetry = voiceEngine.getTelemetry();
      if (outcome.metrics.usedOfflineFallback) {
        setPreviewStatus(outcome.metrics.fallbackReason ?? 'Played offline Android TTS fallback.');
      } else {
        const title = telemetry.voiceTitle || 'FRIDAY';
        const ttfa = outcome.metrics.synthesisTtfaMs
          ? ` (${Math.round(outcome.metrics.synthesisTtfaMs)}ms)`
          : '';
        setPreviewStatus(`Active voice: Fish Audio · ${title}${ttfa}`);
      }
    } catch (err) {
      setPreviewStatus(err instanceof Error ? err.message : 'Voice preview failed.');
    } finally {
      setPreviewLoading(false);
    }
  };

  return (
    <ScreenContainer>
      <View style={styles.headerRow}>
        <View style={styles.titleBlock}>
          <Text style={Typography.h1}>Settings</Text>
          <Text style={Typography.bodySmall}>Account, voice, privacy, and diagnostics</Text>
        </View>
      </View>

      <AccountAuthCard />

      {/* Notification Preferences */}
      <SurfaceCard variant="accentBlue" style={styles.groupCard}>
        <View style={styles.sectionTop}>
          <View style={styles.groupTitleRow}>
            <View style={styles.iconBox}>
              <Ionicons
                name="notifications-outline"
                size={18}
                color={Palette.electricBlueBright}
              />
            </View>
            <View style={styles.groupTitleCopy}>
              <Text style={Typography.h3}>Notification Preferences</Text>
              <Text style={Typography.bodySmall}>
                Alerts for reminders, deadlines, and daily briefings.
              </Text>
            </View>
          </View>
        </View>

        <View style={styles.permissionRow}>
          <Text style={styles.settingLabel}>OS Notification Permission</Text>
          <StatusBadge
            label={notificationPermission.toUpperCase()}
            tone={
              notificationPermission === 'granted'
                ? 'success'
                : notificationPermission === 'denied'
                  ? 'danger'
                  : 'warning'
            }
          />
        </View>
        {notificationPermission !== 'granted' ? (
          <GlowButton
            testID="request-notification-permission-button"
            label="Grant Notification Permission"
            variant="secondary"
            onPress={() => {
              void requestNotificationPermissions();
            }}
          />
        ) : null}

        <View style={styles.itemsContainer}>
          <View style={styles.switchRow}>
            <View style={styles.switchText}>
              <Text style={styles.settingLabel}>Task Reminders</Text>
              <Text style={Typography.bodySmall}>Schedule OS alerts for task reminders & snoozes</Text>
            </View>
            <Switch
              testID="pref-reminders-switch"
              value={preferences.remindersEnabled}
              onValueChange={(value) => {
                void applyPrefsUpdate({ remindersEnabled: value });
              }}
              trackColor={{ false: Palette.navyBorder, true: Palette.lunarViolet }}
              thumbColor={Palette.textPrimary}
            />
          </View>

          <View style={styles.switchRow}>
            <View style={styles.switchText}>
              <Text style={styles.settingLabel}>Deadline Approaching Alerts</Text>
              <Text style={Typography.bodySmall}>Notify before task deadlines arrive</Text>
            </View>
            <Switch
              testID="pref-deadline-alerts-switch"
              value={preferences.deadlineAlertsEnabled}
              onValueChange={(value) => {
                void applyPrefsUpdate({ deadlineAlertsEnabled: value });
              }}
              trackColor={{ false: Palette.navyBorder, true: Palette.lunarViolet }}
              thumbColor={Palette.textPrimary}
            />
          </View>

          <View style={styles.subControl}>
            <Text style={Typography.caption}>DEADLINE ALERT LEAD TIME</Text>
            <View style={styles.chipGrid}>
              {LEAD_MINUTES_OPTIONS.map((mins) => {
                const selected = preferences.deadlineLeadMinutes === mins;
                return (
                  <Pressable
                    key={mins}
                    testID={`lead-minutes-${mins}`}
                    onPress={() => {
                      void applyPrefsUpdate({ deadlineLeadMinutes: mins });
                    }}
                    style={[styles.chip, selected && styles.chipSelected]}>
                    <Text style={[styles.chipText, selected && styles.chipTextSelected]}>
                      {mins}m
                    </Text>
                  </Pressable>
                );
              })}
            </View>
          </View>

          <View style={styles.switchRow}>
            <View style={styles.switchText}>
              <Text style={styles.settingLabel}>Morning Briefing</Text>
              <Text style={Typography.bodySmall}>Daily focus summary at {preferences.morningBriefingTime}</Text>
            </View>
            <Switch
              testID="pref-morning-briefing-switch"
              value={preferences.morningBriefingEnabled}
              onValueChange={(value) => {
                void applyPrefsUpdate({ morningBriefingEnabled: value });
              }}
              trackColor={{ false: Palette.navyBorder, true: Palette.lunarViolet }}
              thumbColor={Palette.textPrimary}
            />
          </View>

          <View style={styles.subControl}>
            <View style={styles.chipGrid}>
              {MORNING_PRESETS.map((time) => {
                const selected = preferences.morningBriefingTime === time;
                return (
                  <Pressable
                    key={time}
                    onPress={() => {
                      setMorningDraftOverride(null);
                      void applyPrefsUpdate({ morningBriefingTime: time });
                    }}
                    style={[styles.chip, selected && styles.chipSelected]}>
                    <Text style={[styles.chipText, selected && styles.chipTextSelected]}>
                      {time}
                    </Text>
                  </Pressable>
                );
              })}
              <TextInput
                value={morningDraft}
                onChangeText={setMorningDraftOverride}
                onEndEditing={() => {
                  const candidate = morningDraft;
                  setMorningDraftOverride(null);
                  void applyPrefsUpdate({ morningBriefingTime: candidate });
                }}
                placeholder="HH:mm"
                placeholderTextColor={Palette.textMuted}
                style={styles.timeInput}
              />
            </View>
          </View>

          <View style={styles.switchRow}>
            <View style={styles.switchText}>
              <Text style={styles.settingLabel}>Evening Review</Text>
              <Text style={Typography.bodySmall}>End-of-day wrap-up at {preferences.eveningReviewTime}</Text>
            </View>
            <Switch
              testID="pref-evening-review-switch"
              value={preferences.eveningReviewEnabled}
              onValueChange={(value) => {
                void applyPrefsUpdate({ eveningReviewEnabled: value });
              }}
              trackColor={{ false: Palette.navyBorder, true: Palette.lunarViolet }}
              thumbColor={Palette.textPrimary}
            />
          </View>

          <View style={styles.subControl}>
            <View style={styles.chipGrid}>
              {EVENING_PRESETS.map((time) => {
                const selected = preferences.eveningReviewTime === time;
                return (
                  <Pressable
                    key={time}
                    onPress={() => {
                      setEveningDraftOverride(null);
                      void applyPrefsUpdate({ eveningReviewTime: time });
                    }}
                    style={[styles.chip, selected && styles.chipSelected]}>
                    <Text style={[styles.chipText, selected && styles.chipTextSelected]}>
                      {time}
                    </Text>
                  </Pressable>
                );
              })}
              <TextInput
                value={eveningDraft}
                onChangeText={setEveningDraftOverride}
                onEndEditing={() => {
                  const candidate = eveningDraft;
                  setEveningDraftOverride(null);
                  void applyPrefsUpdate({ eveningReviewTime: candidate });
                }}
                placeholder="HH:mm"
                placeholderTextColor={Palette.textMuted}
                style={styles.timeInput}
              />
            </View>
          </View>
        </View>
      </SurfaceCard>

      {/* Functional Quiet Hours */}
      <SurfaceCard variant="accentViolet" style={styles.groupCard}>
        <View style={styles.sectionTop}>
          <View style={styles.groupTitleRow}>
            <View style={styles.iconBox}>
              <Ionicons name="moon-outline" size={18} color={Palette.lunarVioletBright} />
            </View>
            <View style={styles.groupTitleCopy}>
              <Text style={Typography.h3}>Quiet Hours</Text>
              <Text style={Typography.bodySmall}>
                Reminders scheduled inside Quiet Hours automatically defer until {preferences.quietHoursEnd}.
              </Text>
            </View>
          </View>
          <StatusBadge
            label={quietActiveNow ? 'Active Now' : 'Scheduled'}
            tone={quietActiveNow ? 'violet' : 'neutral'}
          />
        </View>

        <View style={styles.switchRow}>
          <View style={styles.switchText}>
            <Text style={styles.settingLabel}>Enforce Quiet Hours</Text>
            <Text style={Typography.bodySmall}>
              Window: {preferences.quietHoursStart} – {preferences.quietHoursEnd}
            </Text>
          </View>
          <Switch
            testID="pref-quiet-hours-switch"
            value={preferences.quietHoursEnabled}
            onValueChange={(value) => {
              void applyPrefsUpdate({ quietHoursEnabled: value });
            }}
            trackColor={{ false: Palette.navyBorder, true: Palette.lunarViolet }}
            thumbColor={Palette.textPrimary}
          />
        </View>

        <View style={styles.chipGrid}>
          {QUIET_PRESETS.map((preset) => {
            const selected =
              preferences.quietHoursStart === preset.start &&
              preferences.quietHoursEnd === preset.end;
            return (
              <Pressable
                key={preset.label}
                onPress={() => {
                  setQuietStartOverride(null);
                  setQuietEndOverride(null);
                  void applyPrefsUpdate({
                    quietHoursStart: preset.start,
                    quietHoursEnd: preset.end,
                  });
                }}
                style={[styles.chip, selected && styles.chipSelected]}>
                <Text style={[styles.chipText, selected && styles.chipTextSelected]}>
                  {preset.label}
                </Text>
              </Pressable>
            );
          })}
        </View>

        <View style={styles.quietInputsRow}>
          <View style={styles.quietInputCol}>
            <Text style={Typography.caption}>START (HH:MM)</Text>
            <TextInput
              value={quietStartDraft}
              onChangeText={setQuietStartOverride}
              onEndEditing={() => {
                const candidate = quietStartDraft;
                setQuietStartOverride(null);
                void applyPrefsUpdate({ quietHoursStart: candidate });
              }}
              style={styles.timeInputWide}
            />
          </View>
          <View style={styles.quietInputCol}>
            <Text style={Typography.caption}>END (HH:MM)</Text>
            <TextInput
              value={quietEndDraft}
              onChangeText={setQuietEndOverride}
              onEndEditing={() => {
                const candidate = quietEndDraft;
                setQuietEndOverride(null);
                void applyPrefsUpdate({ quietHoursEnd: candidate });
              }}
              style={styles.timeInputWide}
            />
          </View>
        </View>

        {prefsError ? <Text style={styles.errorText}>{prefsError}</Text> : null}
      </SurfaceCard>

      {/* Voice Preferences */}
      <SurfaceCard testID="voice-preferences-card" variant="accentViolet" style={styles.groupCard}>
        <View style={styles.sectionTop}>
          <View style={styles.groupTitleRow}>
            <View style={styles.iconBox}>
              <Ionicons name="mic-outline" size={18} color={Palette.lunarVioletBright} />
            </View>
            <View style={styles.groupTitleCopy}>
              <Text style={Typography.h3}>Voice Preferences</Text>
              <Text style={Typography.bodySmall}>
                Fish Audio FRIDAY voice, speech recognition, and continuous conversation.
              </Text>
            </View>
          </View>
        </View>

        <View style={styles.permissionRow}>
          <Text style={styles.settingLabel}>Microphone Permission</Text>
          <StatusBadge
            label={micGranted ? 'GRANTED' : 'NOT GRANTED'}
            tone={micGranted ? 'success' : 'warning'}
          />
        </View>
        {!micGranted ? (
          <GlowButton
            testID="request-mic-permission-button"
            label="Grant Microphone Permission"
            variant="secondary"
            onPress={() => {
              void handleRequestMicPermission();
            }}
          />
        ) : null}

        <View style={styles.itemsContainer}>
          <View style={styles.switchRow}>
            <View style={styles.switchText}>
              <Text style={styles.settingLabel}>Voice Output</Text>
              <Text style={Typography.bodySmall}>Speak LUNA replies automatically using Fish Audio</Text>
            </View>
            <Switch
              testID="pref-voice-output-switch"
              value={voicePreferences.voiceOutputEnabled}
              onValueChange={(value) => {
                void updateVoicePreferences({ voiceOutputEnabled: value });
              }}
              trackColor={{ false: Palette.navyBorder, true: Palette.lunarViolet }}
              thumbColor={Palette.textPrimary}
            />
          </View>

          <View style={styles.switchRow}>
            <View style={styles.switchText}>
              <Text style={styles.settingLabel}>Offline Android TTS Fallback</Text>
              <Text style={Typography.bodySmall}>Speak locally when Fish Audio or network is unavailable</Text>
            </View>
            <Switch
              testID="pref-offline-fallback-switch"
              value={voicePreferences.offlineFallbackEnabled}
              onValueChange={(value) => {
                void updateVoicePreferences({ offlineFallbackEnabled: value });
              }}
              trackColor={{ false: Palette.navyBorder, true: Palette.lunarViolet }}
              thumbColor={Palette.textPrimary}
            />
          </View>

          <View style={styles.switchRow}>
            <View style={styles.switchText}>
              <Text style={styles.settingLabel}>Continuous Voice Turns</Text>
              <Text style={Typography.bodySmall}>Listen again automatically after LUNA finishes speaking</Text>
            </View>
            <Switch
              testID="pref-continuous-voice-switch"
              value={voicePreferences.continuousConversation}
              onValueChange={(value) => {
                void updateVoicePreferences({
                  continuousConversation: value,
                  autoListenAfterReply: value,
                });
              }}
              trackColor={{ false: Palette.navyBorder, true: Palette.lunarViolet }}
              thumbColor={Palette.textPrimary}
            />
          </View>
        </View>

        <View style={styles.subControl}>
          <Text style={Typography.caption}>SPEECH SPEED</Text>
          <View style={styles.chipGrid}>
            {SPEECH_SPEED_PRESETS.map((speed) => {
              const selected = Math.abs(voicePreferences.speechSpeed - speed) < 0.02;
              return (
                <Pressable
                  key={speed}
                  testID={`speed-chip-${speed}`}
                  onPress={() => {
                    void updateVoicePreferences({ speechSpeed: speed });
                  }}
                  style={[styles.chip, selected && styles.chipSelected]}>
                  <Text style={[styles.chipText, selected && styles.chipTextSelected]}>
                    {speed.toFixed(2)}×
                  </Text>
                </Pressable>
              );
            })}
          </View>
        </View>

        <View style={styles.subControl}>
          <Text style={Typography.caption}>VOICE EXPRESSION</Text>
          <View style={styles.chipGrid}>
            {EXPRESSION_STYLES.map((styleName) => {
              const selected = voicePreferences.expressionStyle === styleName;
              return (
                <Pressable
                  key={styleName}
                  onPress={() => {
                    void updateVoicePreferences({ expressionStyle: styleName });
                  }}
                  style={[styles.chip, selected && styles.chipSelected]}>
                  <Text style={[styles.chipText, selected && styles.chipTextSelected]}>
                    {styleName}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        </View>

        <View style={styles.subControl}>
          <Text style={Typography.caption}>SPEECH RECOGNITION LOCALE</Text>
          <View style={styles.chipGrid}>
            {RECOGNITION_LOCALES.map((loc) => {
              const selected = voicePreferences.recognitionLocale === loc.id;
              return (
                <Pressable
                  key={loc.id}
                  onPress={() => {
                    void updateVoicePreferences({ recognitionLocale: loc.id });
                  }}
                  style={[styles.chip, selected && styles.chipSelected]}>
                  <Text style={[styles.chipText, selected && styles.chipTextSelected]}>
                    {loc.label}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        </View>

        <GlowButton
          testID="voice-preview-button"
          label={previewLoading ? 'Synthesizing Preview...' : 'Preview L.U.N.A. Voice'}
          onPress={() => {
            void handlePreviewVoice();
          }}
        />
        {previewStatus ? <Text style={Typography.bodySmall}>{previewStatus}</Text> : null}
      </SurfaceCard>

      {/* Proactive Intelligence */}
      <SurfaceCard testID="proactive-preferences-card" variant="accentBlue" style={styles.groupCard}>
        <View style={styles.sectionTop}>
          <View style={styles.groupTitleRow}>
            <View style={styles.iconBox}>
              <Ionicons name="planet-outline" size={18} color={Palette.electricBlueBright} />
            </View>
            <View style={styles.groupTitleCopy}>
              <Text style={Typography.h3}>Proactive Intelligence</Text>
              <Text style={Typography.bodySmall}>
                Spontaneous check-ins, sleep schedule, cooldown caps, and briefings.
              </Text>
            </View>
          </View>
        </View>

        <View style={styles.itemsContainer}>
          <View style={styles.switchRow}>
            <View style={styles.switchText}>
              <Text style={styles.settingLabel}>Enable Proactive Companion</Text>
              <Text style={Typography.bodySmall}>Allow context-aware check-ins, follow-ups, and briefings</Text>
            </View>
            <Switch
              testID="pref-proactive-enabled-switch"
              value={proactivePreferences.enabled}
              onValueChange={(value) => {
                void updateProactivePreferences({ enabled: value });
              }}
              trackColor={{ false: Palette.navyBorder, true: Palette.lunarViolet }}
              thumbColor={Palette.textPrimary}
            />
          </View>

          <View style={styles.switchRow}>
            <View style={styles.switchText}>
              <Text style={styles.settingLabel}>Spontaneous Voice</Text>
              <Text style={Typography.bodySmall}>Speak proactive check-ins when app is open and idle</Text>
            </View>
            <Switch
              testID="pref-proactive-voice-switch"
              value={proactivePreferences.spontaneousVoiceEnabled}
              onValueChange={(value) => {
                void updateProactivePreferences({ spontaneousVoiceEnabled: value });
              }}
              trackColor={{ false: Palette.navyBorder, true: Palette.lunarViolet }}
              thumbColor={Palette.textPrimary}
            />
          </View>

          <View style={styles.switchRow}>
            <View style={styles.switchText}>
              <Text style={styles.settingLabel}>Sleep Schedule Protection</Text>
              <Text style={Typography.bodySmall}>
                Avoid disturbing and detect late-night activity ({proactivePreferences.sleepStart}–{proactivePreferences.sleepEnd})
              </Text>
            </View>
            <Switch
              testID="pref-sleep-schedule-switch"
              value={proactivePreferences.sleepScheduleEnabled}
              onValueChange={(value) => {
                void updateProactivePreferences({ sleepScheduleEnabled: value });
              }}
              trackColor={{ false: Palette.navyBorder, true: Palette.lunarViolet }}
              thumbColor={Palette.textPrimary}
            />
          </View>
        </View>

        <View style={styles.quietInputsRow}>
          <View style={styles.quietInputCol}>
            <Text style={Typography.caption}>SLEEP START (HH:MM)</Text>
            <TextInput
              value={sleepStartDraft}
              onChangeText={setSleepStartOverride}
              onEndEditing={() => {
                const candidate = sleepStartDraft;
                setSleepStartOverride(null);
                void updateProactivePreferences({ sleepStart: candidate }).catch((err) => {
                  setPrefsError(err instanceof Error ? err.message : 'Invalid sleep time.');
                });
              }}
              style={styles.timeInputWide}
            />
          </View>
          <View style={styles.quietInputCol}>
            <Text style={Typography.caption}>WAKE TIME (HH:MM)</Text>
            <TextInput
              value={sleepEndDraft}
              onChangeText={setSleepEndOverride}
              onEndEditing={() => {
                const candidate = sleepEndDraft;
                setSleepEndOverride(null);
                void updateProactivePreferences({ sleepEnd: candidate }).catch((err) => {
                  setPrefsError(err instanceof Error ? err.message : 'Invalid wake time.');
                });
              }}
              style={styles.timeInputWide}
            />
          </View>
        </View>

        <View style={styles.subControl}>
          <Text style={Typography.caption}>VOICE VS NOTIFICATION</Text>
          <View style={styles.chipGrid}>
            {PROACTIVE_DELIVERY_MODES.map((mode) => {
              const selected = proactivePreferences.voiceVsNotification === mode.id;
              return (
                <Pressable
                  key={mode.id}
                  onPress={() => {
                    void updateProactivePreferences({ voiceVsNotification: mode.id });
                  }}
                  style={[styles.chip, selected && styles.chipSelected]}>
                  <Text style={[styles.chipText, selected && styles.chipTextSelected]}>
                    {mode.label}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        </View>

        <View style={styles.subControl}>
          <Text style={Typography.caption}>PERSONALITY INTENSITY</Text>
          <View style={styles.chipGrid}>
            {PROACTIVE_INTENSITIES.map((lvl) => {
              const selected = proactivePreferences.personalityIntensity === lvl;
              return (
                <Pressable
                  key={lvl}
                  onPress={() => {
                    void updateProactivePreferences({ personalityIntensity: lvl });
                  }}
                  style={[styles.chip, selected && styles.chipSelected]}>
                  <Text style={[styles.chipText, selected && styles.chipTextSelected]}>{lvl}</Text>
                </Pressable>
              );
            })}
          </View>
        </View>

        <View style={styles.subControl}>
          <Text style={Typography.caption}>PROACTIVE LANGUAGE</Text>
          <View style={styles.chipGrid}>
            {PROACTIVE_LANGUAGES.map((lang) => {
              const selected = proactivePreferences.languagePreference === lang.id;
              return (
                <Pressable
                  key={lang.id}
                  onPress={() => {
                    void updateProactivePreferences({ languagePreference: lang.id });
                  }}
                  style={[styles.chip, selected && styles.chipSelected]}>
                  <Text style={[styles.chipText, selected && styles.chipTextSelected]}>
                    {lang.label}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        </View>

        <View style={styles.subControl}>
          <Text style={Typography.caption}>MAX DAILY INTERVENTIONS</Text>
          <View style={styles.chipGrid}>
            {DAILY_INTERVENTION_CAPS.map((cap) => {
              const selected = proactivePreferences.maxDailyInterventions === cap;
              return (
                <Pressable
                  key={cap}
                  onPress={() => {
                    void updateProactivePreferences({ maxDailyInterventions: cap });
                  }}
                  style={[styles.chip, selected && styles.chipSelected]}>
                  <Text style={[styles.chipText, selected && styles.chipTextSelected]}>
                    {cap}/day
                  </Text>
                </Pressable>
              );
            })}
          </View>
        </View>

        <View style={styles.subControl}>
          <Text style={Typography.caption}>FOLLOW-UP &amp; REMINDER FREQUENCY</Text>
          <View style={styles.chipGrid}>
            {FREQUENCY_OPTIONS.map((mins) => {
              const selected = proactivePreferences.followUpFrequencyMinutes === mins;
              return (
                <Pressable
                  key={mins}
                  onPress={() => {
                    void updateProactivePreferences({
                      reminderFrequencyMinutes: mins,
                      followUpFrequencyMinutes: mins,
                    });
                  }}
                  style={[styles.chip, selected && styles.chipSelected]}>
                  <Text style={[styles.chipText, selected && styles.chipTextSelected]}>
                    {mins}m
                  </Text>
                </Pressable>
              );
            })}
          </View>
        </View>

        <GlowButton
          testID="proactive-pause-button"
          label={isProactivePaused ? 'Resume Proactive Check-Ins' : 'Pause Proactive Check-Ins (2h)'}
          variant="secondary"
          onPress={() => {
            const nowMs = Date.now();
            setCheckTimeMs(nowMs);
            void updateProactivePreferences({
              pausedUntil: isProactivePaused
                ? null
                : new Date(nowMs + 2 * 3600_000).toISOString(),
            });
          }}
        />

        {proactivePreferences.disabledCategories.length > 0 ? (
          <View style={styles.subControl}>
            <Text style={Typography.caption}>MUTED CATEGORIES (TAP TO RE-ENABLE)</Text>
            <View style={styles.chipGrid}>
              {proactivePreferences.disabledCategories.map((cat) => (
                <Pressable
                  key={cat}
                  onPress={() => {
                    void updateProactivePreferences({
                      disabledCategories: proactivePreferences.disabledCategories.filter(
                        (c) => c !== cat,
                      ),
                    });
                  }}
                  style={styles.chip}>
                  <Text style={styles.chipText}>Re-enable {cat.replace(/_/g, ' ')}</Text>
                </Pressable>
              ))}
            </View>
          </View>
        ) : null}
      </SurfaceCard>

      {/* Memory & Cloud Privacy Settings (Phase 6) */}
      <SurfaceCard style={styles.groupCard}>
        <View style={styles.groupHeader}>
          <View style={styles.groupTitleRow}>
            <View style={styles.iconBox}>
              <Ionicons name="shield-checkmark-outline" size={18} color={Palette.electricBlueBright} />
            </View>
            <View style={styles.groupTitleCopy}>
              <Text style={Typography.h3}>Memory & Privacy Settings</Text>
              <Text style={Typography.bodySmall}>
                Control long-term memory capture, Supabase sync, retention, and credential protection.
              </Text>
            </View>
          </View>
          <StatusBadge label="Active" tone="success" />
        </View>

        <View style={styles.switchRow}>
          <View style={styles.switchText}>
            <Text style={styles.settingLabel}>Long-Term Memory Enabled</Text>
            <Text style={Typography.caption}>Allow L.U.N.A. to retain & recall personal context</Text>
          </View>
          <Switch
            testID="pref-memory-enabled-switch"
            value={memoryPrefs.memoryEnabled}
            onValueChange={(value) => {
              void memoryEngine.updatePrivacyPreferences({ memoryEnabled: value }).then(setMemoryPrefs);
            }}
            trackColor={{ false: Palette.navyBorder, true: Palette.lunarViolet }}
            thumbColor={Palette.textPrimary}
          />
        </View>

        <View style={styles.switchRow}>
          <View style={styles.switchText}>
            <Text style={styles.settingLabel}>Automatic Memory Extraction</Text>
            <Text style={Typography.caption}>Distill durable facts from conversations</Text>
          </View>
          <Switch
            testID="pref-memory-auto-extract-switch"
            value={memoryPrefs.autoExtractEnabled}
            onValueChange={(value) => {
              void memoryEngine
                .updatePrivacyPreferences({ autoExtractEnabled: value })
                .then(setMemoryPrefs);
            }}
            trackColor={{ false: Palette.navyBorder, true: Palette.lunarViolet }}
            thumbColor={Palette.textPrimary}
          />
        </View>

        <View style={styles.switchRow}>
          <View style={styles.switchText}>
            <Text style={styles.settingLabel}>Explicit-Only Mode</Text>
            <Text style={Typography.caption}>Save only when you explicitly ask L.U.N.A. to remember</Text>
          </View>
          <Switch
            testID="pref-memory-explicit-only-switch"
            value={memoryPrefs.explicitOnlyMode}
            onValueChange={(value) => {
              void memoryEngine
                .updatePrivacyPreferences({ explicitOnlyMode: value })
                .then(setMemoryPrefs);
            }}
            trackColor={{ false: Palette.navyBorder, true: Palette.lunarViolet }}
            thumbColor={Palette.textPrimary}
          />
        </View>

        <View style={styles.switchRow}>
          <View style={styles.switchText}>
            <Text style={styles.settingLabel}>Sensitive Info Confirmation</Text>
            <Text style={Typography.caption}>Require explicit approval before saving sensitive topics</Text>
          </View>
          <Switch
            testID="pref-memory-sensitive-confirm-switch"
            value={memoryPrefs.requireSensitiveConfirmation}
            onValueChange={(value) => {
              void memoryEngine
                .updatePrivacyPreferences({ requireSensitiveConfirmation: value })
                .then(setMemoryPrefs);
            }}
            trackColor={{ false: Palette.navyBorder, true: Palette.lunarViolet }}
            thumbColor={Palette.textPrimary}
          />
        </View>

        <View style={styles.switchRow}>
          <View style={styles.switchText}>
            <Text style={styles.settingLabel}>Cloud Sync (Supabase pgvector)</Text>
            <Text style={Typography.caption}>Sync encrypted user-isolated memories across restarts</Text>
          </View>
          <Switch
            testID="pref-memory-cloud-sync-switch"
            value={memoryPrefs.cloudSyncEnabled}
            onValueChange={(value) => {
              void memoryEngine
                .updatePrivacyPreferences({ cloudSyncEnabled: value })
                .then(setMemoryPrefs);
            }}
            trackColor={{ false: Palette.navyBorder, true: Palette.lunarViolet }}
            thumbColor={Palette.textPrimary}
          />
        </View>

        <View style={styles.subControl}>
          <Text style={Typography.caption}>RETENTION PERIOD (EXCLUDES PINNED)</Text>
          <View style={styles.chipGrid}>
            {RETENTION_OPTIONS.map((opt) => {
              const selected = memoryPrefs.retentionDays === opt.days;
              return (
                <Pressable
                  key={opt.label}
                  onPress={() => {
                    void memoryEngine
                      .updatePrivacyPreferences({ retentionDays: opt.days })
                      .then(setMemoryPrefs);
                  }}
                  style={[styles.chip, selected && styles.chipSelected]}>
                  <Text style={[styles.chipText, selected && styles.chipTextSelected]}>
                    {opt.label}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        </View>

        <View style={styles.chipGrid}>
          <Pressable
            onPress={() => {
              void memoryEngine
                .exportMemoriesJson()
                .then((json) =>
                  Share.share({ title: 'L.U.N.A. Memories', message: json }),
                )
                .catch(() => setMemoryStatusNote('Unable to export right now.'));
            }}
            style={styles.chip}
            testID="memory-export-button">
            <Text style={styles.chipText}>Export Memories (JSON)</Text>
          </Pressable>
          <Pressable
            onPress={() => {
              if (!confirmWipe) {
                setConfirmWipe(true);
                setMemoryStatusNote('Tap again to permanently erase all stored memories.');
                return;
              }
              setConfirmWipe(false);
              void memoryEngine.deleteAllMemories(true).then((count) => {
                setMemoryStatusNote(`Deleted ${count} stored memories.`);
              });
            }}
            style={[styles.chip, confirmWipe && styles.chipSelected]}
            testID="memory-wipe-button">
            <Text style={styles.chipText}>
              {confirmWipe ? 'Confirm Wipe All?' : 'Delete All Memories'}
            </Text>
          </Pressable>
        </View>

        {memoryStatusNote ? <Text style={Typography.caption}>{memoryStatusNote}</Text> : null}
      </SurfaceCard>

      <BackgroundSettingsCard />

      <DiagnosticsCard />
    </ScreenContainer>
  );
}

const styles = StyleSheet.create({
  headerRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: Spacing.sm,
  },
  titleBlock: {
    gap: 2,
  },
  groupsList: {
    gap: Spacing.sm,
  },
  groupCard: {
    gap: Spacing.sm,
  },
  sectionTop: {
    gap: Spacing.xs,
  },
  groupHeader: {
    gap: Spacing.xs,
  },
  groupTitleRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: Spacing.sm,
  },
  iconBox: {
    width: 36,
    height: 36,
    borderRadius: Radii.sm,
    backgroundColor: Palette.obsidian,
    borderWidth: 1,
    borderColor: Palette.navyBorder,
    alignItems: 'center',
    justifyContent: 'center',
  },
  groupTitleCopy: {
    flex: 1,
    gap: 2,
  },
  permissionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.sm,
  },
  itemsContainer: {
    gap: Spacing.xs,
    borderTopWidth: 1,
    borderTopColor: Palette.navyBorderSubtle,
    paddingTop: Spacing.xs,
  },
  switchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.sm,
    paddingVertical: 4,
  },
  switchText: {
    flex: 1,
    gap: 2,
  },
  subControl: {
    gap: 6,
    paddingBottom: Spacing.xs,
  },
  chipGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: Spacing.xs,
  },
  chip: {
    paddingHorizontal: Spacing.sm,
    paddingVertical: 6,
    borderRadius: Radii.pill,
    backgroundColor: Palette.obsidian,
    borderWidth: 1,
    borderColor: Palette.navyBorder,
  },
  chipSelected: {
    backgroundColor: Palette.lunarVioletSoft,
    borderColor: Palette.lunarViolet,
  },
  chipText: {
    fontSize: 12,
    fontWeight: '600',
    color: Palette.textSecondary,
  },
  chipTextSelected: {
    color: Palette.textPrimary,
  },
  timeInput: {
    minWidth: 72,
    paddingHorizontal: Spacing.sm,
    paddingVertical: 5,
    borderRadius: Radii.md,
    backgroundColor: Palette.obsidian,
    borderWidth: 1,
    borderColor: Palette.navyBorder,
    color: Palette.textPrimary,
    fontSize: 12,
    textAlign: 'center',
  },
  quietInputsRow: {
    flexDirection: 'row',
    gap: Spacing.sm,
  },
  quietInputCol: {
    flex: 1,
    gap: 4,
  },
  timeInputWide: {
    paddingHorizontal: Spacing.sm,
    paddingVertical: 8,
    borderRadius: Radii.md,
    backgroundColor: Palette.obsidian,
    borderWidth: 1,
    borderColor: Palette.navyBorder,
    color: Palette.textPrimary,
    fontSize: 14,
  },
  settingRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: Spacing.sm,
    paddingVertical: 4,
  },
  settingLabel: {
    ...Typography.bodySmall,
    color: Palette.textPrimary,
    fontWeight: '500',
  },
  settingValue: {
    fontSize: 12,
    color: Palette.textMuted,
    textAlign: 'right',
    flexShrink: 1,
  },
  errorText: {
    fontSize: 12,
    color: '#FB7185',
  },
  engineCard: {
    gap: Spacing.sm,
  },
});
