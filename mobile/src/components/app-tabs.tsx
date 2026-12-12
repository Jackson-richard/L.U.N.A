import React from 'react';
import { Platform } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { Tabs } from 'expo-router';

import { Palette } from '@/design';

export default function AppTabs() {
  return (
    <Tabs
      screenOptions={{
        headerShown: false,
        tabBarActiveTintColor: Palette.electricBlueBright,
        tabBarInactiveTintColor: Palette.textMuted,
        tabBarStyle: {
          backgroundColor: Palette.midnight,
          borderTopColor: 'rgba(124, 92, 255, 0.14)',
          borderTopWidth: 1,
          height: Platform.OS === 'android' ? 62 : 82,
          paddingTop: 6,
          paddingBottom: Platform.OS === 'android' ? 8 : 22,
        },
        tabBarLabelStyle: {
          fontSize: 11,
          fontWeight: '600',
          letterSpacing: 0.3,
        },
      }}>
      <Tabs.Screen
        name="index"
        options={{
          title: 'LUNA',
          tabBarIcon: ({ color, focused }) => (
            <Ionicons
              name={focused ? 'mic' : 'mic-outline'}
              size={22}
              color={
                focused
                  ? Palette.electricBlueBright
                  : typeof color === 'string'
                    ? color
                    : Palette.textMuted
              }
            />
          ),
        }}
      />
      <Tabs.Screen
        name="activity"
        options={{
          title: 'Activity',
          tabBarIcon: ({ color, focused }) => (
            <Ionicons
              name={focused ? 'checkmark-done-circle' : 'checkmark-done-circle-outline'}
              size={22}
              color={typeof color === 'string' ? color : Palette.textMuted}
            />
          ),
        }}
      />
      <Tabs.Screen
        name="memory"
        options={{
          title: 'Memory',
          tabBarIcon: ({ color, focused }) => (
            <Ionicons
              name={focused ? 'layers' : 'layers-outline'}
              size={21}
              color={typeof color === 'string' ? color : Palette.textMuted}
            />
          ),
        }}
      />
      <Tabs.Screen
        name="settings"
        options={{
          title: 'Settings',
          tabBarIcon: ({ color, focused }) => (
            <Ionicons
              name={focused ? 'options' : 'options-outline'}
              size={21}
              color={typeof color === 'string' ? color : Palette.textMuted}
            />
          ),
        }}
      />
      {/* Legacy sub-routes kept reachable via router.push while preserving the 4-tab layout */}
      <Tabs.Screen name="luna" options={{ title: 'LUNA', href: null }} />
      <Tabs.Screen name="tasks" options={{ title: 'Tasks', href: null }} />
      <Tabs.Screen name="workflows" options={{ title: 'Plans', href: null }} />
    </Tabs>
  );
}
