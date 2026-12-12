import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';

import { Palette, Radii, Spacing, Typography } from '../tokens';

interface ProgressBarProps {
  completed: number;
  total: number;
  label?: string;
}

export function ProgressBar({ completed, total, label = 'Daily Progress' }: ProgressBarProps) {
  const ratio = total > 0 ? Math.min(1, Math.max(0, completed / total)) : 0;
  const percent = Math.round(ratio * 100);

  return (
    <View style={styles.container}>
      <View style={styles.header}>
        <Text style={Typography.bodySmall}>{label}</Text>
        <Text style={styles.percentText}>
          {completed}/{total} ({percent}%)
        </Text>
      </View>
      <View style={styles.track} accessibilityRole="progressbar" accessibilityValue={{ now: percent, min: 0, max: 100 }}>
        <LinearGradient
          colors={[Palette.lunarViolet, Palette.electricBlue]}
          start={{ x: 0, y: 0 }}
          end={{ x: 1, y: 0 }}
          style={[styles.fill, { width: `${percent}%` }]}
        />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    gap: Spacing.xs,
  },
  header: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  percentText: {
    fontSize: 13,
    fontWeight: '700',
    color: Palette.electricBlueBright,
  },
  track: {
    height: 10,
    borderRadius: Radii.pill,
    backgroundColor: Palette.obsidian,
    borderWidth: 1,
    borderColor: Palette.navyBorderSubtle,
    overflow: 'hidden',
  },
  fill: {
    height: '100%',
    borderRadius: Radii.pill,
  },
});
