import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  AppState,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  Share,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { router, useFocusEffect } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';

import { getTimeGreeting } from '@/core/dateTime';
import type {
  CognitiveLanguagePreference,
  ConversationTurn,
  VoiceInteractionState,
  VoiceRecognitionLocale,
} from '@/core/types';
import {
  GlowButton,
  Palette,
  Radii,
  ScreenContainer,
  Spacing,
  Typography,
} from '@/design';
import {
  cognitiveEngine,
  type BackendCognitiveStatus,
  type CognitiveTurnOutcome,
} from '@/engines/cognitive/cognitiveEngine';
import { conversationRepository } from '@/engines/cognitive/conversationRepository';
import type { ClientToolResult, PendingToolCall } from '@/engines/cognitive/toolBridge';
import { proactiveEngine } from '@/engines/proactive/proactiveEngine';
import { voiceEngine, type BackendVoiceStatus } from '@/engines/voice/voiceEngine';
import { useTasks } from '@/features/tasks/TasksContext';
import { backgroundNativeBridge } from '@/native/android/backgroundNative';
import { VoiceOrb } from './VoiceOrb';

const LANGUAGES: {
  id: CognitiveLanguagePreference;
  shortLabel: string;
  sttLocale?: VoiceRecognitionLocale;
}[] = [
  { id: 'auto', shortLabel: 'Auto' },
  { id: 'en', shortLabel: 'EN', sttLocale: 'en-US' },
  { id: 'ta', shortLabel: 'தமிழ்', sttLocale: 'ta-IN' },
  { id: 'tanglish', shortLabel: 'Tanglish', sttLocale: 'en-IN' },
];

interface PendingConfirmationState {
  turnId: string;
  calls: PendingToolCall[];
  priorAutoResults: ClientToolResult[];
  hadPriorMutation: boolean;
}

export function LunaInteractionScreen() {
  const {
    refreshTasks,
    voicePreferences,
    updateVoicePreferences,
    backgroundHealth,
  } = useTasks();

  const [voiceState, setVoiceState] = useState<VoiceInteractionState>(voiceEngine.getState());
  const [rmsDb, setRmsDb] = useState<number>(0);
  const [partialSpeech, setPartialSpeech] = useState<string>('');
  const [conversationId, setConversationId] = useState<string | null>(null);
  const [languagePreference, setLanguagePreference] =
    useState<CognitiveLanguagePreference>('auto');
  const [transcript, setTranscript] = useState<ConversationTurn[]>([]);
  const [showFullHistory, setShowFullHistory] = useState(false);
  const [streamingReply, setStreamingReply] = useState<string>('');
  const [activeToolBanner, setActiveToolBanner] = useState<string | null>(null);
  const [pendingConfirmation, setPendingConfirmation] =
    useState<PendingConfirmationState | null>(null);
  const [backendStatus, setBackendStatus] = useState<BackendCognitiveStatus>({
    reachable: false,
    configured: false,
    model: 'checking...',
  });
  const [voiceStatus, setVoiceStatus] = useState<BackendVoiceStatus>({
    reachable: false,
    configured: false,
    status: 'unavailable',
    provider: 'fish_audio',
    model: 'checking...',
    voiceId: '',
  });
  const [voiceNotice, setVoiceNotice] = useState<string | null>(null);
  const [draftText, setDraftText] = useState('');
  const [isBusy, setIsBusy] = useState(false);
  const [lastFailedPrompt, setLastFailedPrompt] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const scrollRef = useRef<React.ComponentRef<typeof ScrollView>>(null);
  const abortControllerRef = useRef<AbortController | null>(null);
  const isBusyRef = useRef<boolean>(false);
  const speechStartedAtRef = useRef<number>(0);
  const latestSendMessageRef = useRef<
    (text: string, skipUserAppend?: boolean, sttMs?: number) => Promise<void>
  >(async () => {});
  const startListeningTurnRef = useRef<() => Promise<void>>(async () => {});

  const refreshConnectionStatus = useCallback(async () => {
    const [cog, voice] = await Promise.all([
      cognitiveEngine.checkStatus(),
      voiceEngine.checkStatus(),
    ]);
    setBackendStatus(cog);
    setVoiceStatus(voice);
  }, []);

  useEffect(() => {
    const unsubVoice = voiceEngine.subscribeState(setVoiceState);
    let active = true;
    void (async () => {
      try {
        const conv = await conversationRepository.getOrCreateActiveConversation();
        await conversationRepository.pruneExpiredMessages(conv.id);
        const messages = await conversationRepository.listMessages(conv.id);
        if (active) {
          setConversationId(conv.id);
          setTranscript(messages);
        }
      } catch (err) {
        if (active) {
          setErrorMessage(
            err instanceof Error ? err.message : 'Unable to load conversation history.',
          );
        }
      }
      await refreshConnectionStatus();
    })();

    const appStateSub = AppState.addEventListener('change', (state) => {
      if (state === 'background' || state === 'inactive') {
        abortControllerRef.current?.abort();
        setPartialSpeech('');
        setRmsDb(0);
        voiceEngine.cleanup();
      }
    });

    return () => {
      active = false;
      unsubVoice();
      appStateSub.remove();
      abortControllerRef.current?.abort();
      voiceEngine.cleanup();
    };
  }, [refreshConnectionStatus]);

  useFocusEffect(
    useCallback(() => {
      void refreshConnectionStatus();
      return () => {
        proactiveEngine.setVoiceConversationActive(false);
        abortControllerRef.current?.abort();
        setPartialSpeech('');
        setRmsDb(0);
        voiceEngine.cleanup();
      };
    }, [refreshConnectionStatus]),
  );

  useEffect(() => {
    proactiveEngine.setVoiceConversationActive(isBusy || voiceState !== 'IDLE');
    // Coordinate foreground TTS/mic state with native wake-word detector so speaker output never self-triggers.
    if (voiceState === 'SPEAKING' || voiceState === 'SYNTHESIZING') {
      void backgroundNativeBridge.setConversationState('SPEAKING', 'foreground_speaking').catch(() => undefined);
    } else if (voiceState === 'LISTENING') {
      void backgroundNativeBridge.setConversationState('LISTENING', 'foreground_listening').catch(() => undefined);
    } else if (voiceState === 'IDLE' || voiceState === 'INTERRUPTED') {
      void backgroundNativeBridge
        .setConversationState(
          backgroundHealth.serviceRunning ? 'STANDBY' : 'DISABLED',
          'foreground_idle',
        )
        .catch(() => undefined);
    }
    return () => {
      proactiveEngine.setVoiceConversationActive(false);
    };
  }, [backgroundHealth.serviceRunning, isBusy, voiceState]);

  const scrollToBottom = () => {
    setTimeout(() => scrollRef.current?.scrollToEnd({ animated: true }), 80);
  };

  const speakResponse = useCallback(
    async (textToSpeak: string): Promise<boolean> => {
      if (!voicePreferences.voiceOutputEnabled || !textToSpeak.trim()) {
        voiceEngine.setState('IDLE');
        return false;
      }

      try {
        const outcome = await voiceEngine.speakText(textToSpeak, voicePreferences);
        if (outcome.metrics.usedOfflineFallback && outcome.metrics.fallbackReason) {
          setVoiceNotice(outcome.metrics.fallbackReason);
        } else {
          setVoiceNotice(null);
        }
        return outcome.interrupted;
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Voice playback unavailable.';
        setVoiceNotice(msg);
        return true;
      }
    },
    [voicePreferences],
  );

  const finalizeOutcome = useCallback(
    async (convId: string, outcome: CognitiveTurnOutcome) => {
      if (outcome.hadTaskMutation) {
        await refreshTasks();
      }

      if (outcome.status === 'confirmation_required') {
        setPendingConfirmation({
          turnId: outcome.turnId,
          calls: outcome.pendingConfirmations,
          priorAutoResults: outcome.autoExecutedResults,
          hadPriorMutation: outcome.hadTaskMutation,
        });
        const firstPrompt = outcome.pendingConfirmations[0]?.confirmation_summary;
        if (firstPrompt) {
          await speakResponse(`Please confirm before I go ahead: ${firstPrompt}`);
        } else {
          voiceEngine.setState('IDLE');
        }
        return;
      }

      const toolSummary =
        outcome.executedTools.length > 0
          ? outcome.executedTools.map((t) => t.summary).join(' · ')
          : null;

      const assistantTurn = await conversationRepository.appendMessage(convId, {
        role: 'assistant',
        text: outcome.reply,
        model: outcome.model,
        toolSummary,
      });

      setTranscript((prev) => [...prev, assistantTurn]);
      setPendingConfirmation(null);
      scrollToBottom();

      const interrupted = await speakResponse(outcome.reply);
      if (
        !interrupted &&
        voicePreferences.continuousConversation &&
        voicePreferences.autoListenAfterReply
      ) {
        await startListeningTurnRef.current();
      }
    },
    [
      refreshTasks,
      speakResponse,
      voicePreferences.autoListenAfterReply,
      voicePreferences.continuousConversation,
    ],
  );

  const sendUserMessage = async (
    textToSend: string,
    skipUserAppend = false,
    sttMs?: number,
  ) => {
    const trimmed = textToSend.trim();
    if (!trimmed || isBusyRef.current || !conversationId) {
      return;
    }

    isBusyRef.current = true;
    setIsBusy(true);
    await voiceEngine.interrupt('THINKING');
    setErrorMessage(null);
    setVoiceNotice(null);
    setLastFailedPrompt(null);
    setStreamingReply('');
    setActiveToolBanner(null);
    setPendingConfirmation(null);

    const controller = new AbortController();
    abortControllerRef.current = controller;
    voiceEngine.setState('THINKING');

    try {
      if (!skipUserAppend) {
        setDraftText('');
        const userTurn = await conversationRepository.appendMessage(conversationId, {
          role: 'user',
          text: trimmed,
        });
        setTranscript((prev) => [...prev, userTurn]);
        scrollToBottom();
      }

      const window = await conversationRepository.getContextWindow(conversationId);
      const historyWithoutCurrent = window.recentMessages.slice(0, -1);

      const outcome = await cognitiveEngine.sendMessage({
        conversationId,
        message: trimmed,
        languagePreference,
        history: historyWithoutCurrent,
        summary: window.summary,
        signal: controller.signal,
        onPartialText: (partial) => {
          setStreamingReply(partial);
          scrollToBottom();
        },
        onToolExecution: (toolNames) => {
          setActiveToolBanner(`Handling ${toolNames.map((n) => n.replace(/_/g, ' ')).join(', ')}...`);
        },
      });

      void sttMs;
      setStreamingReply('');
      setActiveToolBanner(null);
      isBusyRef.current = false;
      setIsBusy(false);
      await finalizeOutcome(conversationId, outcome);
      await refreshConnectionStatus();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to reach LUNA right now.';
      const isCancelled =
        controller.signal.aborted ||
        msg === 'Request cancelled.' ||
        (err instanceof Error && err.name === 'AbortError');
      setStreamingReply('');
      setActiveToolBanner(null);
      if (isCancelled) {
        voiceEngine.setState('INTERRUPTED');
        setVoiceNotice('Cancelled.');
      } else {
        setErrorMessage(msg);
        setLastFailedPrompt(trimmed);
        voiceEngine.setState('ERROR');
        await refreshConnectionStatus();
      }
    } finally {
      abortControllerRef.current = null;
      isBusyRef.current = false;
      setIsBusy(false);
    }
  };
  useEffect(() => {
    latestSendMessageRef.current = sendUserMessage;
  });

  const activeLanguageConfig =
    LANGUAGES.find((l) => l.id === languagePreference) ?? LANGUAGES[0];
  const effectiveSttLocale: VoiceRecognitionLocale =
    activeLanguageConfig.sttLocale ?? voicePreferences.recognitionLocale;

  const startListeningTurn = useCallback(async () => {
    if (isBusyRef.current || !conversationId) return;
    setErrorMessage(null);
    setVoiceNotice(null);
    setPartialSpeech('');
    speechStartedAtRef.current = Date.now();

    try {
      await voiceEngine.startListening({
        locale: effectiveSttLocale,
        onPartialResult: (partial) => {
          setPartialSpeech(partial);
        },
        onRmsChanged: (rms) => {
          setRmsDb(rms);
        },
        onFinalResult: (spokenText) => {
          const sttMs = Math.max(0, Date.now() - speechStartedAtRef.current);
          setPartialSpeech('');
          setRmsDb(0);
          void latestSendMessageRef.current(spokenText, false, sttMs);
        },
        onError: (msg) => {
          setPartialSpeech('');
          setRmsDb(0);
          setVoiceNotice(msg);
        },
      });
    } catch {
      setPartialSpeech('');
      setRmsDb(0);
    }
  }, [conversationId, effectiveSttLocale]);
  useEffect(() => {
    startListeningTurnRef.current = startListeningTurn;
  }, [startListeningTurn]);

  const handleMicOrOrbPress = async () => {
    if (voiceState === 'LISTENING') {
      await voiceEngine.stopListening();
      return;
    }
    if (voiceState === 'SPEAKING' || voiceState === 'SYNTHESIZING') {
      await voiceEngine.interrupt('IDLE');
      if (voicePreferences.continuousConversation) {
        await startListeningTurn();
      } else {
        setVoiceNotice('Paused speaking.');
      }
      return;
    }
    if (isBusyRef.current) {
      abortControllerRef.current?.abort();
      await voiceEngine.interrupt('IDLE');
      return;
    }
    await startListeningTurn();
  };

  const handleCycleLanguage = () => {
    const idx = LANGUAGES.findIndex((item) => item.id === languagePreference);
    const next = LANGUAGES[(idx + 1) % LANGUAGES.length];
    setLanguagePreference(next.id);
    if (next.sttLocale) {
      void updateVoicePreferences({ recognitionLocale: next.sttLocale });
    }
  };

  const handleConfirmation = async (confirmed: boolean) => {
    if (!pendingConfirmation || !conversationId || isBusyRef.current) {
      return;
    }
    const pending = pendingConfirmation;
    setPendingConfirmation(null);
    setErrorMessage(null);
    isBusyRef.current = true;
    setIsBusy(true);
    await voiceEngine.interrupt('THINKING');

    const controller = new AbortController();
    abortControllerRef.current = controller;

    try {
      const window = await conversationRepository.getContextWindow(conversationId);
      const outcome = await cognitiveEngine.resolvePendingConfirmations({
        conversationId,
        turnId: pending.turnId,
        languagePreference,
        history: window.recentMessages,
        summary: window.summary,
        pendingCalls: pending.calls,
        priorAutoResults: pending.priorAutoResults,
        confirmed,
        signal: controller.signal,
      });

      if (pending.hadPriorMutation || outcome.hadTaskMutation) {
        await refreshTasks();
      }
      isBusyRef.current = false;
      setIsBusy(false);
      await finalizeOutcome(conversationId, outcome);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to finish request.';
      if (controller.signal.aborted || msg === 'Request cancelled.') {
        voiceEngine.setState('INTERRUPTED');
      } else {
        setErrorMessage(msg);
        voiceEngine.setState('ERROR');
      }
    } finally {
      abortControllerRef.current = null;
      isBusyRef.current = false;
      setIsBusy(false);
    }
  };

  const handleCancelRequest = () => {
    abortControllerRef.current?.abort();
    void voiceEngine.interrupt('IDLE');
  };

  const handleClearConversation = async () => {
    if (!conversationId || isBusy) return;
    const performClear = async () => {
      await conversationRepository.clearConversation(conversationId);
      setTranscript([]);
      setShowFullHistory(false);
      setPendingConfirmation(null);
      setErrorMessage(null);
      setLastFailedPrompt(null);
    };
    if (Platform.OS === 'web') {
      await performClear();
      return;
    }
    Alert.alert(
      'Clear Session',
      'Clear messages from this view? Saved personal memories stay safe.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Clear',
          style: 'destructive',
          onPress: () => {
            void performClear();
          },
        },
      ],
    );
  };

  const handleCopyOrShareReply = async (text: string) => {
    try {
      await Share.share({ message: text });
    } catch {
      // ignore cancelled share sheet
    }
  };

  const visibleMessages = useMemo(() => {
    if (showFullHistory || transcript.length <= 4) {
      return transcript;
    }
    return transcript.slice(-4);
  }, [showFullHistory, transcript]);

  const isVoiceSpeakingOrPreparing = voiceState === 'SPEAKING' || voiceState === 'SYNTHESIZING';
  const isListeningNow = voiceState === 'LISTENING';
  const hasConversationContent =
    transcript.length > 0 || Boolean(streamingReply) || Boolean(partialSpeech);

  const connectionDotColor = !backendStatus.reachable
    ? Palette.danger
    : voiceStatus.status === 'ready'
      ? Palette.electricBlueBright
      : Palette.warning;

  const companionStatusText = (() => {
    if (activeToolBanner) return activeToolBanner;
    if (voiceState === 'LISTENING') return 'Listening...';
    if (voiceState === 'TRANSCRIBING') return 'Processing speech...';
    if (voiceState === 'THINKING') return 'Thinking...';
    if (voiceState === 'SYNTHESIZING') return 'Preparing voice...';
    if (voiceState === 'SPEAKING') return 'Speaking · Tap orb to interrupt';
    if (!backendStatus.reachable) return 'Cloud offline · Open Settings to connect';
    if (voicePreferences.continuousConversation) return 'Continuous conversation active';
    if (backgroundHealth.serviceRunning) return 'Hey LUNA listening in standby';
    return `${getTimeGreeting()}. How can I help?`;
  })();

  return (
    <ScreenContainer scrollable={false}>
      <KeyboardAvoidingView
        style={styles.flex}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        keyboardVerticalOffset={24}>
        {/* Minimal Cosmic Top Bar */}
        <View style={styles.topBar}>
          <Pressable
            testID="luna-connection-status"
            onPress={() => {
              if (!backendStatus.reachable) {
                router.push('/settings');
              } else {
                void refreshConnectionStatus();
              }
            }}
            style={styles.brandGroup}>
            <View style={[styles.statusDot, { backgroundColor: connectionDotColor }]} />
            <Text style={styles.brandWordmark}>LUNA</Text>
          </Pressable>

          <View style={styles.topControls}>
            <Pressable
              testID="lang-cycle-button"
              onPress={handleCycleLanguage}
              style={styles.subtlePill}>
              <Text style={styles.subtlePillText}>{activeLanguageConfig.shortLabel}</Text>
            </Pressable>

            <Pressable
              testID="voice-continuous-toggle"
              onPress={() => {
                const next = !voicePreferences.continuousConversation;
                void updateVoicePreferences({
                  continuousConversation: next,
                  autoListenAfterReply: next,
                });
              }}
              style={[
                styles.subtlePill,
                voicePreferences.continuousConversation && styles.subtlePillActive,
              ]}>
              <Ionicons
                name="infinite-outline"
                size={13}
                color={
                  voicePreferences.continuousConversation
                    ? Palette.electricBlueBright
                    : Palette.textMuted
                }
              />
              <Text
                style={[
                  styles.subtlePillText,
                  voicePreferences.continuousConversation && styles.subtlePillTextActive,
                ]}>
                Live
              </Text>
            </Pressable>

            {transcript.length > 0 ? (
              <Pressable
                testID="toggle-history-button"
                onPress={() => setShowFullHistory((prev) => !prev)}
                hitSlop={6}
                style={[styles.iconGhostBtn, showFullHistory && styles.subtlePillActive]}>
                <Ionicons
                  name="chatbubbles-outline"
                  size={16}
                  color={showFullHistory ? Palette.electricBlueBright : Palette.textSecondary}
                />
              </Pressable>
            ) : null}

            {transcript.length > 0 ? (
              <Pressable
                testID="clear-conversation-button"
                onPress={() => void handleClearConversation()}
                hitSlop={6}
                style={styles.iconGhostBtn}>
                <Ionicons name="trash-outline" size={16} color={Palette.textMuted} />
              </Pressable>
            ) : null}
          </View>
        </View>

        {/* Holographic LUNA Core Hero */}
        <View style={[styles.coreStage, hasConversationContent && styles.coreStageCompact]}>
          <VoiceOrb
            hero={!hasConversationContent}
            compact={hasConversationContent && (showFullHistory || transcript.length >= 2)}
            hideLabel
            state={
              activeToolBanner
                ? 'EXECUTING'
                : !backendStatus.reachable && voiceState === 'IDLE'
                  ? 'OFFLINE'
                  : backgroundHealth.serviceRunning && voiceState === 'IDLE'
                    ? 'STANDBY'
                    : voiceState
            }
            rmsDb={rmsDb}
            onPress={() => {
              void handleMicOrOrbPress();
            }}
          />
          <Text style={styles.companionSubtitle}>{companionStatusText}</Text>
          {voiceNotice ? <Text style={styles.voiceNotice}>{voiceNotice}</Text> : null}
        </View>

        {/* Minimalist Conversation Feed */}
        <ScrollView
          ref={scrollRef}
          style={styles.transcriptList}
          contentContainerStyle={[
            styles.transcriptContent,
            !hasConversationContent && styles.transcriptEmptyContent,
          ]}
          showsVerticalScrollIndicator={false}>
          {transcript.length > 4 && !showFullHistory ? (
            <Pressable
              testID="expand-earlier-history-button"
              onPress={() => setShowFullHistory(true)}
              style={styles.historyHintRow}>
              <Text style={styles.historyHintText}>
                View {transcript.length - 4} earlier messages
              </Text>
            </Pressable>
          ) : null}

          {visibleMessages.map((turn) => {
            const isLuna = turn.speaker === 'luna';
            return (
              <View
                key={turn.id}
                style={[styles.messageBlock, isLuna ? styles.lunaBlock : styles.userBlock]}>
                <Text style={isLuna ? styles.lunaText : styles.userText}>{turn.text}</Text>
                {turn.toolSummary ? (
                  <Text style={styles.invisibleToolNote}>{turn.toolSummary}</Text>
                ) : null}
                {isLuna ? (
                  <Pressable
                    testID={`copy-reply-${turn.id}`}
                    onPress={() => {
                      void handleCopyOrShareReply(turn.text);
                    }}
                    hitSlop={6}
                    style={styles.shareLink}>
                    <Ionicons name="share-outline" size={12} color={Palette.textMuted} />
                  </Pressable>
                ) : null}
              </View>
            );
          })}

          {partialSpeech ? (
            <View testID="voice-partial-bubble" style={[styles.messageBlock, styles.userBlock]}>
              <Text style={styles.partialText}>{partialSpeech}</Text>
            </View>
          ) : null}

          {streamingReply ? (
            <View style={[styles.messageBlock, styles.lunaBlock]}>
              <Text style={styles.lunaText}>{streamingReply}</Text>
            </View>
          ) : null}

          {pendingConfirmation ? (
            <View testID="action-confirmation-card" style={styles.confirmBox}>
              <Text style={Typography.h3}>Confirm this change?</Text>
              {pendingConfirmation.calls.map((call) => (
                <Text key={call.action_id} style={Typography.bodySmall}>
                  {call.confirmation_summary ?? `Confirm ${call.tool_name}?`}
                </Text>
              ))}
              <View style={styles.confirmActions}>
                <GlowButton
                  testID="confirm-action-cancel"
                  label="Not now"
                  variant="secondary"
                  onPress={() => {
                    void handleConfirmation(false);
                  }}
                  style={styles.confirmBtn}
                />
                <GlowButton
                  testID="confirm-action-approve"
                  label="Yes, do it"
                  onPress={() => {
                    void handleConfirmation(true);
                  }}
                  style={styles.confirmBtn}
                />
              </View>
            </View>
          ) : null}

          {errorMessage ? (
            <View testID="cognitive-error-card" style={styles.errorBox}>
              <Text style={styles.errorText}>{errorMessage}</Text>
              <View style={styles.errorActions}>
                {lastFailedPrompt ? (
                  <Pressable
                    testID="retry-last-message-button"
                    onPress={() => void sendUserMessage(lastFailedPrompt, true)}
                    style={styles.retryLink}>
                    <Ionicons name="refresh" size={13} color={Palette.electricBlueBright} />
                    <Text style={styles.retryText}>Try again</Text>
                  </Pressable>
                ) : null}
                {errorMessage.toLowerCase().includes('settings') ? (
                  <Pressable onPress={() => router.push('/settings')} style={styles.retryLink}>
                    <Text style={styles.retryText}>Open Settings</Text>
                  </Pressable>
                ) : null}
              </View>
            </View>
          ) : null}
        </ScrollView>

        {/* Restraint-Driven Bottom Input Bar */}
        <View style={styles.inputDock}>
          <Pressable
            testID="luna-mic-button"
            accessibilityRole="button"
            accessibilityLabel={
              isListeningNow
                ? 'Stop listening and send'
                : isVoiceSpeakingOrPreparing
                  ? 'Stop speaking'
                  : 'Speak to LUNA'
            }
            onPress={() => {
              void handleMicOrOrbPress();
            }}
            style={({ pressed }) => [
              styles.micBtn,
              isListeningNow && styles.micBtnListening,
              isVoiceSpeakingOrPreparing && styles.micBtnSpeaking,
              pressed && styles.pressed,
            ]}>
            <Ionicons
              name={
                isListeningNow
                  ? 'mic'
                  : isVoiceSpeakingOrPreparing
                    ? 'stop'
                    : 'mic-outline'
              }
              size={20}
              color={isListeningNow ? Palette.textInverse : Palette.electricBlueBright}
            />
          </Pressable>

          <TextInput
            testID="luna-text-input"
            value={draftText}
            onChangeText={setDraftText}
            onSubmitEditing={() => {
              void sendUserMessage(draftText);
            }}
            placeholder={isListeningNow ? 'Listening...' : 'Ask LUNA anything...'}
            placeholderTextColor={Palette.textMuted}
            returnKeyType="send"
            editable={!isBusy}
            style={styles.textInput}
          />

          {isBusy || isVoiceSpeakingOrPreparing ? (
            <Pressable
              testID="luna-cancel-button"
              accessibilityRole="button"
              accessibilityLabel="Cancel response"
              onPress={handleCancelRequest}
              style={styles.cancelBtn}>
              <Ionicons name="stop" size={17} color={Palette.textPrimary} />
            </Pressable>
          ) : (
            <Pressable
              testID="luna-send-button"
              accessibilityRole="button"
              accessibilityLabel="Send message"
              disabled={!draftText.trim() || !conversationId}
              onPress={() => {
                void sendUserMessage(draftText);
              }}
              style={({ pressed }) => [
                styles.sendBtn,
                (!draftText.trim() || !conversationId) && styles.disabledBtn,
                pressed && styles.pressed,
              ]}>
              <Ionicons name="arrow-up" size={18} color={Palette.textInverse} />
            </Pressable>
          )}
        </View>
      </KeyboardAvoidingView>
    </ScreenContainer>
  );
}

const styles = StyleSheet.create({
  flex: {
    flex: 1,
    justifyContent: 'space-between',
  },
  topBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: Spacing.xs,
  },
  brandGroup: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.xs,
  },
  statusDot: {
    width: 7,
    height: 7,
    borderRadius: 4,
  },
  brandWordmark: {
    color: Palette.textPrimary,
    fontSize: 18,
    fontWeight: '600',
    letterSpacing: 3,
  },
  topControls: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  subtlePill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: Radii.pill,
    borderWidth: 1,
    borderColor: Palette.navyBorderSubtle,
    backgroundColor: 'rgba(13, 20, 38, 0.55)',
  },
  subtlePillActive: {
    borderColor: 'rgba(56, 189, 248, 0.5)',
    backgroundColor: 'rgba(56, 189, 248, 0.1)',
  },
  subtlePillText: {
    fontSize: 11,
    fontWeight: '600',
    color: Palette.textMuted,
  },
  subtlePillTextActive: {
    color: Palette.electricBlueBright,
  },
  iconGhostBtn: {
    padding: 6,
    borderRadius: Radii.pill,
  },
  coreStage: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingTop: Spacing.lg,
    paddingBottom: Spacing.md,
    gap: Spacing.xs,
  },
  coreStageCompact: {
    paddingTop: Spacing.xs,
    paddingBottom: Spacing.xs,
  },
  companionSubtitle: {
    fontSize: 14,
    fontWeight: '500',
    color: Palette.textSecondary,
    textAlign: 'center',
    letterSpacing: 0.2,
  },
  voiceNotice: {
    fontSize: 12,
    color: Palette.warning,
    textAlign: 'center',
  },
  transcriptList: {
    flex: 1,
  },
  transcriptContent: {
    gap: Spacing.sm,
    paddingVertical: Spacing.sm,
  },
  transcriptEmptyContent: {
    flexGrow: 1,
  },
  historyHintRow: {
    alignSelf: 'center',
    paddingVertical: 4,
  },
  historyHintText: {
    fontSize: 12,
    color: Palette.electricBlueBright,
  },
  messageBlock: {
    maxWidth: '88%',
    paddingVertical: Spacing.xs,
    paddingHorizontal: Spacing.sm,
    gap: 4,
  },
  userBlock: {
    alignSelf: 'flex-end',
    backgroundColor: 'rgba(124, 92, 255, 0.14)',
    borderRadius: Radii.md,
    borderBottomRightRadius: 4,
  },
  lunaBlock: {
    alignSelf: 'flex-start',
    paddingLeft: 2,
  },
  userText: {
    fontSize: 15,
    lineHeight: 22,
    color: Palette.textPrimary,
  },
  lunaText: {
    fontSize: 16,
    lineHeight: 24,
    color: Palette.textPrimary,
  },
  partialText: {
    fontSize: 15,
    lineHeight: 22,
    color: Palette.textSecondary,
    fontStyle: 'italic',
  },
  invisibleToolNote: {
    fontSize: 11,
    color: Palette.textMuted,
  },
  shareLink: {
    alignSelf: 'flex-start',
    paddingTop: 2,
  },
  confirmBox: {
    gap: Spacing.xs,
    padding: Spacing.md,
    borderRadius: Radii.md,
    backgroundColor: Palette.obsidian,
    borderWidth: 1,
    borderColor: 'rgba(124, 92, 255, 0.35)',
  },
  confirmActions: {
    flexDirection: 'row',
    gap: Spacing.sm,
    marginTop: Spacing.xs,
  },
  confirmBtn: {
    flex: 1,
  },
  errorBox: {
    gap: 6,
    padding: Spacing.sm,
    borderRadius: Radii.md,
    backgroundColor: 'rgba(244, 63, 94, 0.1)',
    borderWidth: 1,
    borderColor: 'rgba(244, 63, 94, 0.28)',
  },
  errorText: {
    fontSize: 13,
    lineHeight: 18,
    color: '#FDA4AF',
  },
  errorActions: {
    flexDirection: 'row',
    gap: Spacing.md,
  },
  retryLink: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  retryText: {
    fontSize: 12,
    fontWeight: '600',
    color: Palette.electricBlueBright,
  },
  inputDock: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.xs,
    paddingVertical: 6,
    paddingHorizontal: 6,
    borderRadius: Radii.pill,
    backgroundColor: Palette.obsidian,
    borderWidth: 1,
    borderColor: Palette.navyBorderSubtle,
  },
  micBtn: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: 'rgba(56, 189, 248, 0.1)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  micBtnListening: {
    backgroundColor: Palette.electricBlue,
  },
  micBtnSpeaking: {
    backgroundColor: Palette.lunarViolet,
  },
  textInput: {
    flex: 1,
    color: Palette.textPrimary,
    fontSize: 15,
    paddingHorizontal: Spacing.xs,
    paddingVertical: 8,
  },
  sendBtn: {
    width: 38,
    height: 38,
    borderRadius: 19,
    backgroundColor: Palette.electricBlueBright,
    alignItems: 'center',
    justifyContent: 'center',
  },
  cancelBtn: {
    width: 38,
    height: 38,
    borderRadius: 19,
    backgroundColor: Palette.danger,
    alignItems: 'center',
    justifyContent: 'center',
  },
  disabledBtn: {
    opacity: 0.3,
  },
  pressed: {
    opacity: 0.8,
  },
});
