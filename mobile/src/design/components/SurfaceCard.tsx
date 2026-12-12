import React from 'react';
import { StyleProp, StyleSheet, View, ViewStyle } from 'react-native';

import { GlowShadows, Palette, Radii, Spacing } from '../tokens';

type SurfaceVariant = 'default' | 'elevated' | 'accentViolet' | 'accentBlue';

interface SurfaceCardProps {
  children: React.ReactNode;
  variant?: SurfaceVariant;
  style?: StyleProp<ViewStyle>;
  testID?: string;
}

export function SurfaceCard({
  children,
  variant = 'default',
  style,
  testID,
}: SurfaceCardProps) {
  return (
    <View
      testID={testID}
      style={[styles.base, variantStyles[variant], style]}>
      {children}
    </View>
  );
}

const styles = StyleSheet.create({
  base: {
    borderRadius: Radii.lg,
    padding: Spacing.md,
    borderWidth: 1,
  },
});

const variantStyles = StyleSheet.create({
  default: {
    backgroundColor: Palette.navySurface,
    borderColor: Palette.navyBorderSubtle,
    ...GlowShadows.subtle,
  },
  elevated: {
    backgroundColor: Palette.navyElevated,
    borderColor: Palette.navyBorder,
    ...GlowShadows.subtle,
  },
  accentViolet: {
    backgroundColor: Palette.navyElevated,
    borderColor: 'rgba(124, 92, 255, 0.42)',
    ...GlowShadows.violet,
  },
  accentBlue: {
    backgroundColor: Palette.navySurface,
    borderColor: 'rgba(56, 189, 248, 0.36)',
    ...GlowShadows.blue,
  },
});
