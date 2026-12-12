import React from 'react';
import { StyleSheet, Text, View } from 'react-native';

import { Palette, Radii, Spacing, Typography } from '../tokens';
import { StatusBadge } from './StatusBadge';
import { SurfaceCard } from './SurfaceCard';

interface EmptyStateCardProps {
  icon: React.ReactNode;
  title: string;
  description: string;
  badgeLabel?: string;
}

export function EmptyStateCard({
  icon,
  title,
  description,
  badgeLabel,
}: EmptyStateCardProps) {
  return (
    <SurfaceCard style={styles.card}>
      <View style={styles.iconCircle}>{icon}</View>
      {badgeLabel ? <StatusBadge label={badgeLabel} tone="neutral" /> : null}
      <Text style={[Typography.h3, styles.centered]}>{title}</Text>
      <Text style={[Typography.bodySmall, styles.centered]}>{description}</Text>
    </SurfaceCard>
  );
}

const styles = StyleSheet.create({
  card: {
    alignItems: 'center',
    paddingVertical: Spacing.xl,
    paddingHorizontal: Spacing.lg,
    gap: Spacing.sm,
  },
  iconCircle: {
    width: 48,
    height: 48,
    borderRadius: Radii.pill,
    backgroundColor: Palette.navyElevated,
    borderWidth: 1,
    borderColor: Palette.navyBorder,
    alignItems: 'center',
    justifyContent: 'center',
  },
  centered: {
    textAlign: 'center',
  },
});
