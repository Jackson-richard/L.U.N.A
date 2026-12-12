import React from 'react';
import { StyleSheet, Text, View } from 'react-native';

import { GlowButton, Palette, Radii, Spacing, Typography } from '@/design';
import { logger } from '@/core/logger';

interface ErrorBoundaryState {
  hasError: boolean;
  message: string;
}

export class LunaErrorBoundary extends React.Component<
  { children: React.ReactNode },
  ErrorBoundaryState
> {
  state: ErrorBoundaryState = {
    hasError: false,
    message: '',
  };

  static getDerivedStateFromError(error: unknown): ErrorBoundaryState {
    const rawMsg = error instanceof Error ? error.message : 'Unexpected UI recovery error.';
    return {
      hasError: true,
      message: rawMsg.slice(0, 180),
    };
  }

  componentDidCatch(error: unknown): void {
    logger.error('LunaErrorBoundary', 'Captured unhandled interface exception', {
      message: error instanceof Error ? error.message : String(error),
    });
  }

  private handleReset = () => {
    this.setState({ hasError: false, message: '' });
  };

  render() {
    if (!this.state.hasError) {
      return this.props.children;
    }

    return (
      <View style={styles.container}>
        <View style={styles.card}>
          <Text style={Typography.caption}>L.U.N.A. SAFE RECOVERY</Text>
          <Text style={Typography.h2}>Interface paused to protect your data</Text>
          <Text style={Typography.bodySmall}>
            {this.state.message || 'An unexpected rendering issue occurred.'}
          </Text>
          <GlowButton
            testID="error-boundary-recover-button"
            label="Recover L.U.N.A."
            onPress={this.handleReset}
          />
        </View>
      </View>
    );
  }
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: Palette.midnight,
    alignItems: 'center',
    justifyContent: 'center',
    padding: Spacing.lg,
  },
  card: {
    width: '100%',
    maxWidth: 420,
    gap: Spacing.sm,
    padding: Spacing.lg,
    borderRadius: Radii.md,
    backgroundColor: Palette.navySurface,
    borderWidth: 1,
    borderColor: Palette.navyBorder,
  },
});
