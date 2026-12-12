import React from 'react';
import { StyleSheet, Text, View } from 'react-native';

import { Palette, Radii, Spacing } from '../tokens';

export type BadgeTone = 'violet' | 'blue' | 'success' | 'warning' | 'danger' | 'neutral';

interface StatusBadgeProps {
  label: string;
  tone?: BadgeTone;
}

export function StatusBadge({ label, tone = 'neutral' }: StatusBadgeProps) {
  const colors = toneColors[tone];
  return (
    <View style={[styles.badge, { backgroundColor: colors.bg, borderColor: colors.border }]}>
      <View style={[styles.dot, { backgroundColor: colors.text }]} />
      <Text style={[styles.label, { color: colors.text }]}>{label}</Text>
    </View>
  );
}

const toneColors: Record<BadgeTone, { bg: string; border: string; text: string }> = {
  violet: {
    bg: Palette.lunarVioletSoft,
    border: 'rgba(124, 92, 255, 0.38)',
    text: Palette.lunarVioletBright,
  },
  blue: {
    bg: Palette.electricBlueSoft,
    border: 'rgba(56, 189, 248, 0.38)',
    text: Palette.electricBlueBright,
  },
  success: {
    bg: Palette.successSoft,
    border: 'rgba(34, 197, 94, 0.35)',
    text: '#4ADE80',
  },
  warning: {
    bg: Palette.warningSoft,
    border: 'rgba(245, 158, 11, 0.38)',
    text: '#FBBF24',
  },
  danger: {
    bg: Palette.dangerSoft,
    border: 'rgba(244, 63, 94, 0.38)',
    text: '#FB7185',
  },
  neutral: {
    bg: Palette.navyElevated,
    border: Palette.navyBorder,
    text: Palette.textSecondary,
  },
};

const styles = StyleSheet.create({
  badge: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-start',
    gap: 6,
    paddingHorizontal: Spacing.sm - 2,
    paddingVertical: 4,
    borderRadius: Radii.pill,
    borderWidth: 1,
  },
  dot: {
    width: 6,
    height: 6,
    borderRadius: 3,
  },
  label: {
    fontSize: 11,
    fontWeight: '600',
    letterSpacing: 0.3,
  },
});
