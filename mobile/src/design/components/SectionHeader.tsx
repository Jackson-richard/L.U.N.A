import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { Palette, Spacing, Typography } from '../tokens';

interface SectionHeaderProps {
  title: string;
  subtitle?: string;
  actionLabel?: string;
  onActionPress?: () => void;
}

export function SectionHeader({
  title,
  subtitle,
  actionLabel,
  onActionPress,
}: SectionHeaderProps) {
  return (
    <View style={styles.row}>
      <View style={styles.titles}>
        <Text style={Typography.h2}>{title}</Text>
        {subtitle ? <Text style={Typography.bodySmall}>{subtitle}</Text> : null}
      </View>
      {actionLabel && onActionPress ? (
        <Pressable onPress={onActionPress} hitSlop={8}>
          <Text style={styles.action}>{actionLabel}</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.sm,
  },
  titles: {
    flex: 1,
    gap: 2,
  },
  action: {
    fontSize: 13,
    fontWeight: '600',
    color: Palette.electricBlue,
  },
});
