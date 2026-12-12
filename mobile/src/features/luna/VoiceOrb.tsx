import React, { useEffect, useState } from 'react';
import { AccessibilityInfo, AppState, Image, Pressable, StyleSheet, Text, View } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import Animated, {
  Easing,
  useAnimatedStyle,
  useSharedValue,
  withRepeat,
  withSequence,
  withTiming,
} from 'react-native-reanimated';

import type { VoiceInteractionState } from '@/core/types';
import { GlowShadows, Palette, Spacing, Typography } from '@/design';

const LUNA_CORE_IMAGE = require('../../../assets/images/luna-core-reference.png');

export type HolographicCoreState =
  | VoiceInteractionState
  | 'STANDBY'
  | 'EXECUTING'
  | 'OFFLINE';

interface VoiceOrbProps {
  state: HolographicCoreState;
  rmsDb?: number;
  onPress?: () => void;
  compact?: boolean;
  hero?: boolean;
  paused?: boolean;
  hideLabel?: boolean;
}

const STATE_META: Record<
  HolographicCoreState,
  {
    label: string;
    colors: [string, string, string];
    ringColor: string;
    particleColor: string;
    orbitDurationMs: number;
  }
> = {
  IDLE: {
    label: 'Idle',
    colors: ['#2C216B', Palette.lunarViolet, '#1D4ED8'],
    ringColor: 'rgba(124, 92, 255, 0.36)',
    particleColor: Palette.lunarVioletBright,
    orbitDurationMs: 14000,
  },
  STANDBY: {
    label: 'Hey LUNA Standby',
    colors: ['#1E1B4B', '#4C1D95', '#0284C7'],
    ringColor: 'rgba(56, 189, 248, 0.42)',
    particleColor: Palette.electricBlueBright,
    orbitDurationMs: 12000,
  },
  LISTENING: {
    label: 'Listening',
    colors: [Palette.electricBlue, '#3B82F6', Palette.lunarViolet],
    ringColor: 'rgba(56, 189, 248, 0.72)',
    particleColor: '#BAE6FD',
    orbitDurationMs: 4200,
  },
  TRANSCRIBING: {
    label: 'Transcribing',
    colors: ['#6366F1', Palette.electricBlue, Palette.lunarVioletBright],
    ringColor: 'rgba(99, 102, 241, 0.65)',
    particleColor: Palette.electricBlueBright,
    orbitDurationMs: 3600,
  },
  THINKING: {
    label: 'Thinking',
    colors: ['#9333EA', Palette.lunarVioletBright, Palette.electricBlue],
    ringColor: 'rgba(155, 130, 255, 0.68)',
    particleColor: Palette.lunarVioletBright,
    orbitDurationMs: 2600,
  },
  SYNTHESIZING: {
    label: 'Preparing Voice',
    colors: ['#7C3AED', Palette.lunarViolet, '#0EA5E9'],
    ringColor: 'rgba(124, 92, 255, 0.68)',
    particleColor: Palette.electricBlueBright,
    orbitDurationMs: 3000,
  },
  SPEAKING: {
    label: 'Speaking',
    colors: ['#22D3EE', Palette.electricBlue, Palette.lunarViolet],
    ringColor: 'rgba(34, 211, 238, 0.78)',
    particleColor: '#E0F2FE',
    orbitDurationMs: 2800,
  },
  EXECUTING: {
    label: 'Executing Workflow',
    colors: ['#0EA5E9', Palette.electricBlue, '#6D28D9'],
    ringColor: 'rgba(56, 189, 248, 0.7)',
    particleColor: Palette.electricBlueBright,
    orbitDurationMs: 3200,
  },
  INTERRUPTED: {
    label: 'Interrupted',
    colors: ['#F59E0B', '#D97706', Palette.lunarViolet],
    ringColor: 'rgba(245, 158, 11, 0.55)',
    particleColor: '#FDE68A',
    orbitDurationMs: 10000,
  },
  ERROR: {
    label: 'Attention Required',
    colors: ['#F43F5E', '#BE123C', '#4C1D95'],
    ringColor: 'rgba(244, 63, 94, 0.62)',
    particleColor: '#FDA4AF',
    orbitDurationMs: 12000,
  },
  OFFLINE: {
    label: 'Local Mode (Offline)',
    colors: ['#1E293B', '#334155', '#3B2F78'],
    ringColor: 'rgba(148, 163, 184, 0.35)',
    particleColor: '#94A3B8',
    orbitDurationMs: 18000,
  },
};

export function VoiceOrb({
  state,
  rmsDb = 0,
  onPress,
  compact = false,
  hero = false,
  paused = false,
  hideLabel = false,
}: VoiceOrbProps) {
  const pulse = useSharedValue(1);
  const haloOpacity = useSharedValue(0.35);
  const outerOrbitDeg = useSharedValue(0);
  const innerOrbitDeg = useSharedValue(0);
  const coreSpinDeg = useSharedValue(0);

  const [reduceMotion, setReduceMotion] = useState(false);
  const [appActive, setAppActive] = useState(AppState.currentState === 'active');

  useEffect(() => {
    void AccessibilityInfo.isReduceMotionEnabled?.()
      .then((enabled) => setReduceMotion(Boolean(enabled)))
      .catch(() => undefined);

    const sub = AppState.addEventListener?.('change', (next) => {
      setAppActive(next === 'active');
    });
    return () => {
      sub?.remove?.();
    };
  }, []);

  const meta = STATE_META[state] ?? STATE_META.IDLE;
  const animationsPaused = paused || reduceMotion || !appActive;

  useEffect(() => {
    if (animationsPaused) {
      pulse.value = withTiming(1, { duration: 180 });
      haloOpacity.value = withTiming(state === 'OFFLINE' ? 0.22 : 0.4, { duration: 180 });
      return;
    }

    outerOrbitDeg.value = withRepeat(
      withTiming(360, { duration: meta.orbitDurationMs, easing: Easing.ease }),
      -1,
      false,
    );
    innerOrbitDeg.value = withRepeat(
      withTiming(-360, {
        duration: Math.max(1800, Math.round(meta.orbitDurationMs * 0.72)),
        easing: Easing.ease,
      }),
      -1,
      false,
    );
    coreSpinDeg.value = withRepeat(
      withTiming(360, {
        duration: Math.max(4800, Math.round(meta.orbitDurationMs * 1.45)),
        easing: Easing.ease,
      }),
      -1,
      false,
    );

    if (state === 'IDLE' || state === 'STANDBY' || state === 'OFFLINE' || state === 'INTERRUPTED') {
      pulse.value = withRepeat(
        withSequence(
          withTiming(1.04, { duration: 2200, easing: Easing.inOut(Easing.ease) }),
          withTiming(1.0, { duration: 2200, easing: Easing.inOut(Easing.ease) }),
        ),
        -1,
        false,
      );
      haloOpacity.value = withRepeat(
        withSequence(
          withTiming(state === 'OFFLINE' ? 0.28 : 0.48, { duration: 2200 }),
          withTiming(0.2, { duration: 2200 }),
        ),
        -1,
        false,
      );
      return;
    }

    if (state === 'LISTENING') {
      const normalized = Math.min(1, Math.max(0, (rmsDb + 2) / 12));
      const peakScale = 1.09 + normalized * 0.14;
      pulse.value = withRepeat(
        withSequence(
          withTiming(peakScale, { duration: 460, easing: Easing.out(Easing.ease) }),
          withTiming(0.98, { duration: 460, easing: Easing.in(Easing.ease) }),
        ),
        -1,
        false,
      );
      haloOpacity.value = withTiming(0.72 + normalized * 0.22, { duration: 220 });
      return;
    }

    if (
      state === 'TRANSCRIBING' ||
      state === 'THINKING' ||
      state === 'SYNTHESIZING' ||
      state === 'EXECUTING'
    ) {
      pulse.value = withRepeat(
        withSequence(
          withTiming(1.09, { duration: 320 }),
          withTiming(0.96, { duration: 320 }),
        ),
        -1,
        false,
      );
      haloOpacity.value = withTiming(0.7, { duration: 220 });
      return;
    }

    if (state === 'ERROR') {
      pulse.value = withTiming(0.96, { duration: 220 });
      haloOpacity.value = withTiming(0.58, { duration: 220 });
      return;
    }

    // SPEAKING
    pulse.value = withRepeat(
      withSequence(
        withTiming(1.15, { duration: 260 }),
        withTiming(1.02, { duration: 260 }),
      ),
      -1,
      false,
    );
    haloOpacity.value = withTiming(0.86, { duration: 200 });
  }, [
    animationsPaused,
    coreSpinDeg,
    haloOpacity,
    innerOrbitDeg,
    meta.orbitDurationMs,
    outerOrbitDeg,
    pulse,
    rmsDb,
    state,
  ]);

  const orbAnimatedStyle = useAnimatedStyle(() => ({
    transform: [{ scale: pulse.value }],
  }));

  const coreLogoAnimatedStyle = useAnimatedStyle(() => ({
    transform: [{ rotate: `${coreSpinDeg.value}deg` }],
  }));

  const haloAnimatedStyle = useAnimatedStyle(() => ({
    opacity: haloOpacity.value,
    transform: [{ scale: pulse.value * 1.12 }],
  }));

  const outerOrbitStyle = useAnimatedStyle(() => ({
    transform: [{ rotate: `${outerOrbitDeg.value}deg` }],
  }));

  const innerOrbitStyle = useAnimatedStyle(() => ({
    transform: [{ rotate: `${innerOrbitDeg.value}deg` }],
  }));

  const areaSize = compact ? 104 : hero ? 236 : 196;
  const haloSize = compact ? 92 : hero ? 212 : 176;
  const outerRingSize = compact ? 86 : hero ? 196 : 162;
  const innerRingSize = compact ? 74 : hero ? 174 : 144;
  const coreSize = compact ? 60 : hero ? 148 : 118;
  const pupilSize = compact ? 24 : hero ? 52 : 46;

  return (
    <View style={[styles.wrapper, compact && styles.wrapperCompact]}>
      <Pressable
        testID="voice-orb-pressable"
        onPress={onPress}
        disabled={!onPress}
        accessibilityRole="button"
        accessibilityLabel={`LUNA holographic core, current state ${meta.label}.`}
        style={[styles.pressableArea, { width: areaSize, height: areaSize }]}>
        <Animated.View
          style={[
            styles.outerHalo,
            {
              width: haloSize,
              height: haloSize,
              borderRadius: haloSize / 2,
              borderColor: meta.ringColor,
            },
            haloAnimatedStyle,
          ]}
        />

        {/* Outer orbital ring with holographic energy particle */}
        <Animated.View
          style={[
            styles.orbitRing,
            {
              width: outerRingSize,
              height: outerRingSize,
              borderRadius: outerRingSize / 2,
              borderColor: meta.ringColor,
            },
            outerOrbitStyle,
          ]}>
          <View style={[styles.particleTop, { backgroundColor: meta.particleColor }]} />
          <View style={[styles.particleBottom, { backgroundColor: Palette.lunarVioletBright }]} />
        </Animated.View>

        {/* Inner counter-rotating circuitry ring */}
        <Animated.View
          style={[
            styles.innerOrbitRing,
            {
              width: innerRingSize,
              height: innerRingSize,
              borderRadius: innerRingSize / 2,
              borderColor: Palette.electricBlue,
            },
            innerOrbitStyle,
          ]}>
          <View style={[styles.reticleNodeLeft, { backgroundColor: Palette.electricBlueBright }]} />
        </Animated.View>

        {/* Luminous Official LUNA Holographic Core */}
        <Animated.View
          style={[
            styles.orbContainer,
            {
              width: coreSize,
              height: coreSize,
              borderRadius: coreSize / 2,
              borderColor: meta.ringColor,
            },
            orbAnimatedStyle,
          ]}>
          <LinearGradient
            colors={['#03040A', '#070B18', '#05070D']}
            start={{ x: 0.15, y: 0.1 }}
            end={{ x: 0.85, y: 0.9 }}
            style={styles.orbGradient}>
            <LinearGradient
              colors={[meta.colors[0], 'rgba(5, 7, 13, 0.25)', meta.colors[2]]}
              start={{ x: 0, y: 0 }}
              end={{ x: 1, y: 1 }}
              style={[
                styles.stateTintLayer,
                { opacity: state === 'OFFLINE' ? 0.22 : state === 'IDLE' ? 0.28 : 0.48 },
              ]}
            />
            <Animated.View
              style={[
                styles.coreReferenceImageWrap,
                {
                  width: coreSize * 0.96,
                  height: coreSize * 0.96,
                  opacity: state === 'OFFLINE' ? 0.45 : 0.96,
                },
                coreLogoAnimatedStyle,
              ]}>
              <Image
                testID="luna-core-reference-image"
                source={LUNA_CORE_IMAGE}
                resizeMode="contain"
                accessibilityIgnoresInvertColors
                style={{ width: coreSize * 0.96, height: coreSize * 0.96 }}
              />
            </Animated.View>
            <View style={styles.reticleAxisH} />
            <View style={styles.reticleAxisV} />
            <View
              style={[
                styles.innerCore,
                {
                  width: pupilSize * 0.42,
                  height: pupilSize * 0.42,
                  borderRadius: (pupilSize * 0.42) / 2,
                  borderColor: meta.particleColor,
                },
              ]}
            />
          </LinearGradient>
        </Animated.View>
      </Pressable>
      {!hideLabel ? <Text style={styles.stateLabel}>{meta.label}</Text> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  wrapper: {
    alignItems: 'center',
    justifyContent: 'center',
    gap: Spacing.md,
    paddingVertical: Spacing.sm,
  },
  wrapperCompact: {
    gap: Spacing.xs,
    paddingVertical: 0,
  },
  pressableArea: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  outerHalo: {
    position: 'absolute',
    borderWidth: 1.5,
    backgroundColor: 'rgba(124, 92, 255, 0.08)',
  },
  orbitRing: {
    position: 'absolute',
    borderWidth: 1,
    borderStyle: 'dashed',
    alignItems: 'center',
    justifyContent: 'center',
  },
  innerOrbitRing: {
    position: 'absolute',
    borderWidth: 1,
    opacity: 0.52,
    alignItems: 'center',
    justifyContent: 'center',
  },
  particleTop: {
    position: 'absolute',
    top: -3,
    width: 6,
    height: 6,
    borderRadius: 3,
  },
  particleBottom: {
    position: 'absolute',
    bottom: -2,
    width: 5,
    height: 5,
    borderRadius: 2.5,
  },
  reticleNodeLeft: {
    position: 'absolute',
    left: -3,
    width: 5,
    height: 5,
    borderRadius: 2.5,
  },
  orbContainer: {
    overflow: 'hidden',
    borderWidth: 1,
    backgroundColor: '#03040A',
    ...GlowShadows.violet,
  },
  orbGradient: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  stateTintLayer: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
  },
  coreReferenceImageWrap: {
    position: 'absolute',
    alignItems: 'center',
    justifyContent: 'center',
  },
  reticleAxisH: {
    position: 'absolute',
    width: '82%',
    height: 1,
    backgroundColor: 'rgba(226, 244, 255, 0.16)',
  },
  reticleAxisV: {
    position: 'absolute',
    height: '82%',
    width: 1,
    backgroundColor: 'rgba(226, 244, 255, 0.16)',
  },
  innerCore: {
    backgroundColor: 'rgba(243, 246, 252, 0.22)',
    borderWidth: 1,
    borderColor: 'rgba(224, 242, 254, 0.6)',
  },
  stateLabel: {
    ...Typography.caption,
    color: Palette.electricBlueBright,
    letterSpacing: 1.2,
  },
});
