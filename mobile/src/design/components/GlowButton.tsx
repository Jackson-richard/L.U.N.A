import React from 'react';
import { Pressable, StyleProp, StyleSheet, Text, ViewStyle } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';

import { GlowShadows, Palette, Radii, Spacing, Typography } from '../tokens';

type ButtonVariant = 'primary' | 'secondary' | 'ghost';

interface GlowButtonProps {
  label: string;
  onPress: () => void;
  variant?: ButtonVariant;
  icon?: React.ReactNode;
  disabled?: boolean;
  style?: StyleProp<ViewStyle>;
  accessibilityLabel?: string;
  testID?: string;
}

export function GlowButton({
  label,
  onPress,
  variant = 'primary',
  icon,
  disabled = false,
  style,
  accessibilityLabel,
  testID,
}: GlowButtonProps) {
  if (variant === 'primary') {
    return (
      <Pressable
        testID={testID}
        accessibilityRole="button"
        accessibilityLabel={accessibilityLabel ?? label}
        disabled={disabled}
        onPress={onPress}
        style={({ pressed }) => [
          styles.primaryWrapper,
          disabled && styles.disabled,
          pressed && styles.pressed,
          style,
        ]}>
        <LinearGradient
          colors={[Palette.lunarViolet, '#5A67F2', Palette.electricBlue]}
          start={{ x: 0, y: 0 }}
          end={{ x: 1, y: 1 }}
          style={styles.primaryGradient}>
          {icon}
          <Text style={styles.primaryLabel}>{label}</Text>
        </LinearGradient>
      </Pressable>
    );
  }

  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [
        styles.nonPrimaryBase,
        variant === 'secondary' ? styles.secondary : styles.ghost,
        disabled && styles.disabled,
        pressed && styles.pressed,
        style,
      ]}>
      {icon}
      <Text style={variant === 'secondary' ? styles.secondaryLabel : styles.ghostLabel}>
        {label}
      </Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  primaryWrapper: {
    borderRadius: Radii.pill,
    overflow: 'hidden',
    ...GlowShadows.violet,
  },
  primaryGradient: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: Spacing.xs,
    paddingVertical: Spacing.sm + 2,
    paddingHorizontal: Spacing.lg,
    minHeight: 48,
  },
  primaryLabel: {
    ...Typography.h3,
    color: Palette.textPrimary,
    fontWeight: '700',
  },
  nonPrimaryBase: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: Spacing.xs,
    borderRadius: Radii.pill,
    paddingVertical: Spacing.sm,
    paddingHorizontal: Spacing.md,
    minHeight: 44,
  },
  secondary: {
    backgroundColor: Palette.navyElevated,
    borderWidth: 1,
    borderColor: Palette.navyBorder,
  },
  secondaryLabel: {
    ...Typography.h3,
    color: Palette.textPrimary,
  },
  ghost: {
    backgroundColor: 'transparent',
  },
  ghostLabel: {
    ...Typography.h3,
    color: Palette.electricBlue,
  },
  pressed: {
    opacity: 0.85,
    transform: [{ scale: 0.985 }],
  },
  disabled: {
    opacity: 0.45,
  },
});
