import React, { useState } from 'react';
import { Pressable, StyleSheet, Switch, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';

import {
  GlowButton,
  Palette,
  Radii,
  Spacing,
  StatusBadge,
  SurfaceCard,
  Typography,
} from '@/design';
import { backgroundEngine } from '@/engines/background/backgroundEngine';
import { useTasks } from '@/features/tasks/TasksContext';
import { backgroundNativeBridge } from '@/native/android/backgroundNative';

const SENSITIVITY_PRESETS = [
  { label: 'Low (0.40)', value: 0.4 },
  { label: 'Balanced (0.65)', value: 0.65 },
  { label: 'High (0.85)', value: 0.85 },
] as const;

const TIMEOUT_PRESETS = [8, 12, 20] as const;

export function BackgroundSettingsCard() {
  const {
    backgroundPreferences,
    backgroundHealth,
    updateBackgroundPreferences,
    stopAllBackgroundActivity,
    refreshBackgroundHealth,
  } = useTasks();

  const [showDiagnostics, setShowDiagnostics] = useState(false);
  const [actionNote, setActionNote] = useState<string | null>(null);

  const serviceActive = backgroundHealth.serviceRunning;
  const modelReady = backgroundHealth.wakeWord.modelReady;

  const handleDiagnosticWake = async () => {
    setActionNote('Triggering hands-free pipeline test turn...');
    try {
      const outcome = await backgroundEngine.triggerDiagnosticWakeTurn();
      setActionNote(
        outcome.handled
          ? `Diagnostic turn completed: "${outcome.transcript ?? ''}"`
          : `Pipeline check finished (${outcome.reason}).`,
      );
      await refreshBackgroundHealth();
    } catch (err) {
      setActionNote(err instanceof Error ? err.message : 'Diagnostic trigger failed.');
    }
  };

  return (
    <SurfaceCard variant="accentBlue" style={styles.card}>
      <View style={styles.sectionTop}>
        <View style={styles.titleRow}>
          <View style={styles.iconBox}>
            <Ionicons name="radio-outline" size={18} color={Palette.electricBlueBright} />
          </View>
          <View style={styles.titleCopy}>
            <Text style={Typography.h3}>Background Intelligence &amp; Hands-Free</Text>
            <Text style={Typography.bodySmall}>
              Permitted Android foreground wake-word standby, WorkManager sync, and AlarmManager scheduling.
            </Text>
          </View>
        </View>
        <StatusBadge
          label={serviceActive ? backgroundHealth.state : 'Standby Off'}
          tone={serviceActive ? 'success' : 'neutral'}
        />
      </View>

      <Text style={Typography.caption}>
        Privacy &amp; Battery Notice: Background microphone listening is OFF by default. Enabling standby displays an ongoing Android notification and processes 16kHz audio strictly in RAM with zero audio saved to disk.
      </Text>

      <View style={styles.itemsContainer}>
        <View style={styles.switchRow}>
          <View style={styles.switchText}>
            <Text style={styles.settingLabel}>Enable &ldquo;Hey LUNA&rdquo; Wake Word</Text>
            <Text style={Typography.bodySmall}>
              ONNX Runtime offline wake detection ({backgroundHealth.wakeWord.modelStatus.replace(/_/g, ' ')})
            </Text>
          </View>
          <Switch
            testID="pref-hey-luna-switch"
            value={backgroundPreferences.heyLunaEnabled}
            onValueChange={(value) => {
              void updateBackgroundPreferences({
                heyLunaEnabled: value,
                backgroundListeningEnabled: value ? backgroundPreferences.backgroundListeningEnabled : false,
              });
            }}
            trackColor={{ false: Palette.navyBorder, true: Palette.lunarViolet }}
            thumbColor={Palette.textPrimary}
          />
        </View>

        <View style={styles.switchRow}>
          <View style={styles.switchText}>
            <Text style={styles.settingLabel}>Background Listening (Foreground Service)</Text>
            <Text style={Typography.bodySmall}>
              Requires microphone permission &amp; visible notification indicator
            </Text>
          </View>
          <Switch
            testID="pref-background-listening-switch"
            value={backgroundPreferences.backgroundListeningEnabled}
            onValueChange={(value) => {
              void updateBackgroundPreferences({
                heyLunaEnabled: value ? true : backgroundPreferences.heyLunaEnabled,
                backgroundListeningEnabled: value,
              });
            }}
            trackColor={{ false: Palette.navyBorder, true: Palette.lunarViolet }}
            thumbColor={Palette.textPrimary}
          />
        </View>

        <View style={styles.switchRow}>
          <View style={styles.switchText}>
            <Text style={styles.settingLabel}>Proactive Spoken Reminders</Text>
            <Text style={Typography.bodySmall}>
              Speak high-priority background reminders aloud (respects Quiet Hours)
            </Text>
          </View>
          <Switch
            testID="pref-proactive-spoken-switch"
            value={backgroundPreferences.proactiveSpokenRemindersEnabled}
            onValueChange={(value) => {
              void updateBackgroundPreferences({ proactiveSpokenRemindersEnabled: value });
            }}
            trackColor={{ false: Palette.navyBorder, true: Palette.lunarViolet }}
            thumbColor={Palette.textPrimary}
          />
        </View>

        <View style={styles.switchRow}>
          <View style={styles.switchText}>
            <Text style={styles.settingLabel}>Scheduled Background Workflows</Text>
            <Text style={Typography.bodySmall}>
              Allow WorkManager periodic evaluation &amp; AlarmManager triggers
            </Text>
          </View>
          <Switch
            testID="pref-scheduled-workflows-switch"
            value={backgroundPreferences.scheduledWorkflowsEnabled}
            onValueChange={(value) => {
              void updateBackgroundPreferences({ scheduledWorkflowsEnabled: value });
            }}
            trackColor={{ false: Palette.navyBorder, true: Palette.lunarViolet }}
            thumbColor={Palette.textPrimary}
          />
        </View>

        <View style={styles.subControl}>
          <Text style={Typography.caption}>WAKE-WORD SENSITIVITY</Text>
          <View style={styles.chipGrid}>
            {SENSITIVITY_PRESETS.map((preset) => {
              const selected =
                Math.abs(backgroundPreferences.wakeWordSensitivity - preset.value) < 0.05;
              return (
                <Pressable
                  key={preset.label}
                  onPress={() => {
                    void updateBackgroundPreferences({ wakeWordSensitivity: preset.value });
                  }}
                  style={[styles.chip, selected && styles.chipSelected]}>
                  <Text style={[styles.chipText, selected && styles.chipTextSelected]}>
                    {preset.label}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        </View>

        <View style={styles.subControl}>
          <Text style={Typography.caption}>HANDS-FREE LISTEN TIMEOUT</Text>
          <View style={styles.chipGrid}>
            {TIMEOUT_PRESETS.map((secs) => {
              const selected = backgroundPreferences.conversationTimeoutSeconds === secs;
              return (
                <Pressable
                  key={secs}
                  onPress={() => {
                    void updateBackgroundPreferences({ conversationTimeoutSeconds: secs });
                  }}
                  style={[styles.chip, selected && styles.chipSelected]}>
                  <Text style={[styles.chipText, selected && styles.chipTextSelected]}>{secs}s</Text>
                </Pressable>
              );
            })}
          </View>
        </View>

        <View style={styles.statusBox}>
          <View style={styles.rowBetween}>
            <Text style={styles.settingLabel}>ONNX Wake Model</Text>
            <StatusBadge
              label={modelReady ? 'Bundled' : 'Model Pending'}
              tone={modelReady ? 'success' : 'violet'}
            />
          </View>
          <Text style={Typography.caption}>{backgroundHealth.wakeWord.statusMessage}</Text>
          <Text style={Typography.caption}>{backgroundHealth.battery.guidance}</Text>
        </View>

        <View style={styles.chipGrid}>
          <Pressable
            onPress={() => {
              void backgroundNativeBridge.openBatterySettings();
            }}
            style={styles.chip}>
            <Text style={styles.chipText}>Battery Settings</Text>
          </Pressable>
          <Pressable
            onPress={() => {
              void backgroundNativeBridge.openExactAlarmSettings();
            }}
            style={styles.chip}>
            <Text style={styles.chipText}>Exact Alarm Permission</Text>
          </Pressable>
          <Pressable
            testID="bg-toggle-diagnostics-button"
            onPress={() => {
              setShowDiagnostics((prev) => !prev);
              void refreshBackgroundHealth();
            }}
            style={[styles.chip, showDiagnostics && styles.chipSelected]}>
            <Text style={[styles.chipText, showDiagnostics && styles.chipTextSelected]}>
              {showDiagnostics ? 'Hide Diagnostics' : 'Background Diagnostics'}
            </Text>
          </Pressable>
        </View>

        {showDiagnostics ? (
          <View style={styles.diagnosticsPanel} testID="bg-diagnostics-panel">
            <Text style={Typography.caption}>LIVE TELEMETRY &amp; SCHEDULER DIAGNOSTICS</Text>
            <Text style={Typography.bodySmall}>
              Service: {backgroundHealth.serviceRunning ? 'Running' : 'Stopped'} · State:{' '}
              {backgroundHealth.state}
            </Text>
            <Text style={Typography.bodySmall}>
              Permissions: Mic={backgroundHealth.permissions.microphoneGranted ? 'OK' : 'Off'} ·
              Notif={backgroundHealth.permissions.notificationsGranted ? 'OK' : 'Off'} · ExactAlarm=
              {backgroundHealth.permissions.exactAlarmPermitted ? 'OK' : 'Inexact'}
            </Text>
            <Text style={Typography.bodySmall}>
              Wake detections: {backgroundHealth.telemetry.wakeDetectionCount} · Debounced/suppressed:{' '}
              {backgroundHealth.telemetry.falseTriggerSuppressedCount} · Timeouts:{' '}
              {backgroundHealth.telemetry.conversationTimeoutCount}
            </Text>
            <Text style={Typography.bodySmall}>
              Persisted alarms: {backgroundHealth.telemetry.persistedAlarmsCount} · WorkManager runs:{' '}
              {backgroundHealth.telemetry.workerRunCount} · Alarm fires:{' '}
              {backgroundHealth.telemetry.alarmFireCount}
            </Text>
            {backgroundHealth.telemetry.lastRecoveryReason ? (
              <Text style={Typography.caption}>
                Recovery: {backgroundHealth.telemetry.lastRecoveryReason}
              </Text>
            ) : null}
            <View style={styles.chipGrid}>
              <Pressable
                testID="bg-test-wake-button"
                onPress={() => {
                  void handleDiagnosticWake();
                }}
                style={styles.chip}>
                <Text style={styles.chipText}>Test Hands-Free Turn</Text>
              </Pressable>
              <Pressable
                onPress={() => {
                  void backgroundEngine.enqueueDeferredSync('settings_manual_check', false);
                  setActionNote('Enqueued WorkManager background evaluation check.');
                }}
                style={styles.chip}>
                <Text style={styles.chipText}>Enqueue WorkManager Sync</Text>
              </Pressable>
            </View>
          </View>
        ) : null}

        {actionNote ? <Text style={Typography.caption}>{actionNote}</Text> : null}

        <GlowButton
          testID="bg-stop-all-button"
          label="Stop All Background Activity"
          variant="secondary"
          onPress={() => {
            void stopAllBackgroundActivity();
            setActionNote('All background listening & scheduled background tasks stopped.');
          }}
        />
      </View>
    </SurfaceCard>
  );
}

const styles = StyleSheet.create({
  card: {
    gap: Spacing.sm,
  },
  sectionTop: {
    gap: Spacing.xs,
  },
  titleRow: {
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
  titleCopy: {
    flex: 1,
    gap: 2,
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
    gap: Spacing.md,
    paddingVertical: 4,
  },
  switchText: {
    flex: 1,
    gap: 2,
  },
  settingLabel: {
    fontSize: 13,
    color: Palette.textPrimary,
    fontWeight: '600',
  },
  subControl: {
    gap: Spacing.xs,
    paddingTop: Spacing.xs,
  },
  chipGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: Spacing.xs,
  },
  chip: {
    paddingHorizontal: Spacing.sm,
    paddingVertical: 6,
    borderRadius: Radii.pill,
    borderWidth: 1,
    borderColor: Palette.navyBorder,
    backgroundColor: Palette.obsidian,
  },
  chipSelected: {
    borderColor: Palette.electricBlue,
    backgroundColor: Palette.navyElevated,
  },
  chipText: {
    fontSize: 12,
    fontWeight: '600',
    color: Palette.textSecondary,
  },
  chipTextSelected: {
    color: Palette.electricBlueBright,
  },
  statusBox: {
    gap: 4,
    padding: Spacing.xs,
    borderRadius: Radii.sm,
    backgroundColor: Palette.obsidian,
    borderWidth: 1,
    borderColor: Palette.navyBorderSubtle,
  },
  rowBetween: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  diagnosticsPanel: {
    gap: 6,
    padding: Spacing.sm,
    borderRadius: Radii.sm,
    backgroundColor: Palette.obsidian,
    borderWidth: 1,
    borderColor: Palette.navyBorder,
  },
});
