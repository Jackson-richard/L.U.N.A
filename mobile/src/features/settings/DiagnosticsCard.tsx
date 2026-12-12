import React, { useCallback, useState } from 'react';
import { Pressable, Share, StyleSheet, Text, TextInput, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';

import {
  AppConfig,
  getActiveBackendBaseUrl,
  isLocalhostOrEmulatorUrl,
  isValidBackendUrl,
} from '@/core/config';
import { getRecentSanitizedLogs, type SanitizedLogEntry } from '@/core/logger';
import { preferencesRepository } from '@/engines/preferences/preferencesRepository';
import {
  Palette,
  Radii,
  Spacing,
  StatusBadge,
  SurfaceCard,
  Typography,
} from '@/design';
import { authService } from '@/engines/auth/authService';
import {
  cognitiveEngine,
  type BackendCognitiveStatus,
} from '@/engines/cognitive/cognitiveEngine';
import { memoryEngine } from '@/engines/memory/memoryEngine';
import {
  voiceEngine,
  type BackendVoiceStatus,
  type VoiceTelemetrySnapshot,
} from '@/engines/voice/voiceEngine';
import { useTasks } from '@/features/tasks/TasksContext';

export function DiagnosticsCard() {
  const { backgroundHealth, refreshBackgroundHealth } = useTasks();

  const [expanded, setExpanded] = useState(false);
  const [probing, setProbing] = useState(false);
  const [cogStatus, setCogStatus] = useState<BackendCognitiveStatus | null>(null);
  const [voiceStatus, setVoiceStatus] = useState<BackendVoiceStatus | null>(null);
  const [voiceTelemetry, setVoiceTelemetry] = useState<VoiceTelemetrySnapshot>(() =>
    voiceEngine.getTelemetry(),
  );
  const [pendingSyncCount, setPendingSyncCount] = useState<number>(0);
  const [authSignedIn, setAuthSignedIn] = useState<boolean>(false);
  const [recentLogs, setRecentLogs] = useState<SanitizedLogEntry[]>([]);
  const [exportStatus, setExportStatus] = useState<string | null>(null);
  const [serverDraft, setServerDraft] = useState<string>(() => getActiveBackendBaseUrl());
  const [serverStatusMsg, setServerStatusMsg] = useState<string | null>(null);

  const runLiveDiagnostics = useCallback(async () => {
    setProbing(true);
    setExportStatus(null);
    try {
      const [cog, voice, pendingSync, session] = await Promise.all([
        cognitiveEngine.checkStatus().catch(() => ({
          reachable: false,
          configured: false,
          model: 'unavailable',
          error: 'Backend unreachable',
        })),
        voiceEngine.checkStatus().catch(() => ({
          reachable: false,
          configured: false,
          status: 'unavailable' as const,
          provider: 'fish_audio',
          model: 'unavailable',
          voiceId: '',
        })),
        memoryEngine.getPendingSyncCount().catch(() => 0),
        authService.getSession().catch(() => null),
      ]);
      await refreshBackgroundHealth().catch(() => undefined);
      setCogStatus(cog);
      setVoiceStatus(voice);
      setVoiceTelemetry(voiceEngine.getTelemetry());
      setPendingSyncCount(pendingSync);
      setAuthSignedIn(Boolean(session));
      setRecentLogs(getRecentSanitizedLogs().slice(-6).reverse());
    } finally {
      setProbing(false);
    }
  }, [refreshBackgroundHealth]);

  const handleToggle = () => {
    const next = !expanded;
    setExpanded(next);
    if (next) {
      void runLiveDiagnostics();
    }
  };

  const handleExportDiagnostics = async () => {
    const activeUrl = getActiveBackendBaseUrl();
    const payload = {
      exportedAt: new Date().toISOString(),
      appVersion: AppConfig.appVersion,
      phase: AppConfig.phase,
      isDevBuild: AppConfig.isDevBuild,
      backendUrlConfigured: isValidBackendUrl(activeUrl) && !isLocalhostOrEmulatorUrl(activeUrl),
      activeBackendUrl: activeUrl || 'unconfigured',
      cognitive: cogStatus
        ? { reachable: cogStatus.reachable, configured: cogStatus.configured, model: cogStatus.model }
        : 'not_probed',
      voice: voiceStatus
        ? {
            reachable: voiceStatus.reachable,
            configured: voiceStatus.configured,
            status: voiceStatus.status,
            provider: voiceStatus.provider,
            model: voiceStatus.model,
            voiceId: voiceStatus.voiceId,
            voiceTitle: voiceStatus.voiceTitle ?? null,
            activeRuntimeProvider: voiceTelemetry.activeProvider,
            usedFallback: voiceTelemetry.usedFallback,
          }
        : 'not_probed',
      supabase: {
        configured: authService.isConfigured,
        authenticated: authSignedIn,
        pendingMemorySyncCount: pendingSyncCount,
      },
      background: {
        serviceRunning: backgroundHealth.serviceRunning,
        state: backgroundHealth.state,
        wakeWordStatus: backgroundHealth.wakeWord.modelStatus,
        wakeModelReady: backgroundHealth.wakeWord.modelReady,
        persistedAlarmsCount: backgroundHealth.telemetry.persistedAlarmsCount,
      },
      recentSanitizedLogs: getRecentSanitizedLogs().slice(-15),
    };

    try {
      await Share.share({
        title: 'L.U.N.A. Sanitized Diagnostics',
        message: JSON.stringify(payload, null, 2),
      });
      setExportStatus('Sanitized diagnostics report shared cleanly.');
    } catch {
      setExportStatus('Unable to open share sheet for diagnostics.');
    }
  };

  return (
    <SurfaceCard style={styles.card}>
      <View style={styles.headerRow}>
        <View style={styles.titleRow}>
          <View style={styles.iconBox}>
            <Ionicons name="pulse-outline" size={18} color={Palette.electricBlueBright} />
          </View>
          <View style={styles.titleCopy}>
            <Text style={Typography.h3}>System Diagnostics &amp; Health</Text>
            <Text style={Typography.bodySmall}>
              Version {AppConfig.appVersion} · Connectivity, ONNX readiness, sync queue &amp; safe export
            </Text>
          </View>
        </View>
        <StatusBadge
          label={`v${AppConfig.appVersion}`}
          tone="blue"
        />
      </View>

      {!isValidBackendUrl(getActiveBackendBaseUrl()) ? (
        <Text style={styles.warningText}>
          Cloud server URL is missing. Configure EXPO_PUBLIC_BACKEND_URL or enter it below.
        </Text>
      ) : null}

      <View style={styles.actionsRow}>
        <Pressable
          testID="diagnostics-toggle-button"
          onPress={handleToggle}
          style={[styles.chip, expanded && styles.chipSelected]}>
          <Text style={[styles.chipText, expanded && styles.chipTextSelected]}>
            {expanded ? 'Hide System Diagnostics' : 'Inspect System Diagnostics'}
          </Text>
        </Pressable>
        {expanded ? (
          <>
            <Pressable
              testID="diagnostics-refresh-button"
              onPress={() => {
                void runLiveDiagnostics();
              }}
              style={styles.chip}>
              <Text style={styles.chipText}>{probing ? 'Probing...' : 'Re-Probe Services'}</Text>
            </Pressable>
            <Pressable
              testID="diagnostics-export-button"
              onPress={() => {
                void handleExportDiagnostics();
              }}
              style={styles.chip}>
              <Text style={styles.chipText}>Export Sanitized JSON</Text>
            </Pressable>
          </>
        ) : null}
      </View>

      {expanded ? (
        <View style={styles.detailsPanel} testID="system-diagnostics-panel">
          <View style={styles.metricRow}>
            <Text style={styles.metricLabel}>App Version</Text>
            <Text style={styles.metricValue}>
              {AppConfig.displayName} v{AppConfig.appVersion} (Phase {AppConfig.phase})
            </Text>
          </View>
          <View style={styles.metricRow}>
            <Text style={styles.metricLabel}>Backend Connectivity</Text>
            <Text style={styles.metricValue}>
              {cogStatus?.reachable ? 'Reachable' : 'Offline / Unreachable'} (
              {isValidBackendUrl(getActiveBackendBaseUrl())
                ? isLocalhostOrEmulatorUrl(getActiveBackendBaseUrl())
                  ? 'Local'
                  : 'Remote'
                : 'Unconfigured'}
              )
            </Text>
          </View>
          <View style={styles.metricRow}>
            <Text style={styles.metricLabel}>Active Endpoint</Text>
            <Text style={styles.metricValue} numberOfLines={1}>
              {getActiveBackendBaseUrl() || 'Not set'}
            </Text>
          </View>
          <View style={styles.metricRow}>
            <Text style={styles.metricLabel}>Gemini Cognitive</Text>
            <Text style={styles.metricValue}>
              {cogStatus?.configured ? `Ready (${cogStatus.model})` : 'Unavailable offline'}
            </Text>
          </View>
          <View style={styles.metricRow}>
            <Text style={styles.metricLabel}>Active Voice Provider</Text>
            <Text style={styles.metricValue}>
              {voiceStatus?.configured && voiceStatus.reachable
                ? `${voiceStatus.provider} · ${voiceStatus.voiceTitle || 'FRIDAY'} (${voiceStatus.model})`
                : voiceTelemetry.activeProvider === 'android_tts'
                  ? 'Android TTS (Fallback)'
                  : 'Fish Audio (Unreachable)'}
            </Text>
          </View>
          {voiceStatus?.voiceId ? (
            <View style={styles.metricRow}>
              <Text style={styles.metricLabel}>Voice Reference ID</Text>
              <Text style={styles.metricValue}>{voiceStatus.voiceId}</Text>
            </View>
          ) : null}
          <View style={styles.serverOverrideBox}>
            <Text style={Typography.caption}>CLOUD SERVER OVERRIDE (HTTPS OR LOCAL)</Text>
            <View style={styles.serverInputRow}>
              <TextInput
                testID="diagnostics-server-url-input"
                value={serverDraft}
                onChangeText={setServerDraft}
                placeholder="https://your-luna-backend.onrender.com"
                placeholderTextColor={Palette.textMuted}
                autoCapitalize="none"
                autoCorrect={false}
                style={styles.serverInput}
              />
              <Pressable
                testID="diagnostics-save-server-button"
                onPress={() => {
                  void (async () => {
                    try {
                      const saved = await preferencesRepository.setCustomBackendUrl(serverDraft);
                      setServerStatusMsg(
                        saved ? `Saved server URL: ${saved}` : 'Cleared server override.',
                      );
                      await runLiveDiagnostics();
                    } catch (err) {
                      setServerStatusMsg(
                        err instanceof Error ? err.message : 'Invalid server URL.',
                      );
                    }
                  })();
                }}
                style={styles.chip}>
                <Text style={styles.chipText}>Apply</Text>
              </Pressable>
            </View>
            {serverStatusMsg ? <Text style={Typography.caption}>{serverStatusMsg}</Text> : null}
          </View>
          <View style={styles.metricRow}>
            <Text style={styles.metricLabel}>Supabase Auth &amp; Sync</Text>
            <Text style={styles.metricValue}>
              {authService.isConfigured ? (authSignedIn ? 'Signed In' : 'Guest') : 'Unconfigured'} ·{' '}
              {pendingSyncCount} pending
            </Text>
          </View>
          <View style={styles.metricRow}>
            <Text style={styles.metricLabel}>Wake-Word ONNX Model</Text>
            <Text style={styles.metricValue}>
              {backgroundHealth.wakeWord.modelStatus} (ready=
              {String(backgroundHealth.wakeWord.modelReady)})
            </Text>
          </View>
          <View style={styles.metricRow}>
            <Text style={styles.metricLabel}>Background Service</Text>
            <Text style={styles.metricValue}>
              {backgroundHealth.serviceRunning ? 'Active' : 'Stopped'} · {backgroundHealth.state}
            </Text>
          </View>

          <View style={styles.logsSection}>
            <Text style={Typography.caption}>RECENT SANITIZED LOGS</Text>
            {recentLogs.length === 0 ? (
              <Text style={Typography.caption}>No recent errors or warnings recorded.</Text>
            ) : (
              recentLogs.map((entry, idx) => (
                <Text key={`${entry.timestamp}-${idx}`} style={Typography.caption} numberOfLines={2}>
                  [{entry.level.toUpperCase()}] {entry.scope}: {entry.message}
                </Text>
              ))
            )}
          </View>
        </View>
      ) : null}

      {exportStatus ? <Text style={Typography.caption}>{exportStatus}</Text> : null}
    </SurfaceCard>
  );
}

const styles = StyleSheet.create({
  card: {
    gap: Spacing.sm,
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.sm,
  },
  titleRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: Spacing.sm,
    flex: 1,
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
  warningText: {
    fontSize: 12,
    color: Palette.warning,
  },
  actionsRow: {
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
  detailsPanel: {
    gap: 6,
    padding: Spacing.sm,
    borderRadius: Radii.sm,
    backgroundColor: Palette.obsidian,
    borderWidth: 1,
    borderColor: Palette.navyBorder,
  },
  metricRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    gap: Spacing.sm,
  },
  metricLabel: {
    fontSize: 12,
    color: Palette.textSecondary,
    fontWeight: '600',
  },
  metricValue: {
    fontSize: 12,
    color: Palette.textPrimary,
    flexShrink: 1,
    textAlign: 'right',
  },
  logsSection: {
    gap: 3,
    paddingTop: Spacing.xs,
    borderTopWidth: 1,
    borderTopColor: Palette.navyBorderSubtle,
  },
  serverOverrideBox: {
    gap: 6,
    paddingTop: Spacing.xs,
    borderTopWidth: 1,
    borderTopColor: Palette.navyBorderSubtle,
  },
  serverInputRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.xs,
  },
  serverInput: {
    flex: 1,
    color: Palette.textPrimary,
    backgroundColor: Palette.midnight,
    borderWidth: 1,
    borderColor: Palette.navyBorder,
    borderRadius: Radii.sm,
    paddingHorizontal: Spacing.sm,
    paddingVertical: 7,
    fontSize: 12,
  },
});
