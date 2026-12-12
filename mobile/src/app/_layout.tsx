import React, { useEffect } from 'react';
import { DarkTheme, ThemeProvider } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import { StatusBar } from 'expo-status-bar';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import AppTabs from '@/components/app-tabs';
import { LunaErrorBoundary } from '@/components/LunaErrorBoundary';
import { Palette } from '@/design';
import { TasksProvider } from '@/features/tasks/TasksContext';

void SplashScreen.preventAutoHideAsync().catch(() => undefined);

const LunaNavigationTheme = {
  ...DarkTheme,
  colors: {
    ...DarkTheme.colors,
    primary: Palette.lunarViolet,
    background: Palette.midnight,
    card: Palette.navySurface,
    text: Palette.textPrimary,
    border: Palette.navyBorderSubtle,
    notification: Palette.electricBlue,
  },
};

export default function RootLayout() {
  useEffect(() => {
    void SplashScreen.hideAsync().catch(() => undefined);
  }, []);

  return (
    <SafeAreaProvider>
      <ThemeProvider value={LunaNavigationTheme}>
        <LunaErrorBoundary>
          <TasksProvider>
            <StatusBar style="light" />
            <AppTabs />
          </TasksProvider>
        </LunaErrorBoundary>
      </ThemeProvider>
    </SafeAreaProvider>
  );
}
