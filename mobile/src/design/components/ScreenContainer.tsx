import React from 'react';
import { ScrollView, StyleProp, StyleSheet, View, ViewStyle } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { Palette, Spacing } from '../tokens';

interface ScreenContainerProps {
  children: React.ReactNode;
  scrollable?: boolean;
  contentStyle?: StyleProp<ViewStyle>;
  testID?: string;
}

export function ScreenContainer({
  children,
  scrollable = true,
  contentStyle,
  testID,
}: ScreenContainerProps) {
  return (
    <SafeAreaView style={styles.safeArea} edges={['top', 'left', 'right']} testID={testID}>
      <View style={styles.ambientTopGlow} pointerEvents="none" />
      {scrollable ? (
        <ScrollView
          style={styles.flex}
          contentContainerStyle={[styles.scrollContent, contentStyle]}
          showsVerticalScrollIndicator={false}
          keyboardShouldPersistTaps="handled">
          <View style={styles.responsiveInner}>{children}</View>
        </ScrollView>
      ) : (
        <View style={[styles.flex, styles.fixedContent, contentStyle]}>
          <View style={[styles.responsiveInner, styles.flex]}>{children}</View>
        </View>
      )}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: {
    flex: 1,
    backgroundColor: Palette.midnight,
  },
  flex: {
    flex: 1,
  },
  ambientTopGlow: {
    position: 'absolute',
    top: -120,
    alignSelf: 'center',
    width: 340,
    height: 220,
    borderRadius: 170,
    backgroundColor: 'rgba(124, 92, 255, 0.08)',
  },
  scrollContent: {
    paddingHorizontal: Spacing.md,
    paddingTop: Spacing.sm,
    paddingBottom: 108,
  },
  fixedContent: {
    paddingHorizontal: Spacing.md,
    paddingTop: Spacing.sm,
    paddingBottom: 92,
  },
  responsiveInner: {
    width: '100%',
    maxWidth: 720,
    alignSelf: 'center',
    gap: Spacing.md,
  },
});
