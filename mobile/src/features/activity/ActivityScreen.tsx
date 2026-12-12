import React, { useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { Palette, Radii, ScreenContainer, Spacing, Typography } from '@/design';
import { TasksScreen } from '@/features/tasks/TasksScreen';
import { useTasks } from '@/features/tasks/TasksContext';
import { WorkflowScreen } from '@/features/workflow/WorkflowScreen';

type ActivitySegment = 'tasks' | 'plans';

export function ActivityScreen() {
  const { progress, dailyRitual, triggerManualBriefing } = useTasks();
  const [segment, setSegment] = useState<ActivitySegment>('tasks');

  return (
    <View style={styles.root}>
      <View style={styles.headerShell}>
        <View style={styles.headerRow}>
          <View>
            <Text style={Typography.h1}>Activity</Text>
            <Text style={Typography.bodySmall}>
              {progress.pending} open · {progress.completed} done
            </Text>
          </View>
          {dailyRitual ? (
            <Pressable
              testID="activity-ritual-button"
              onPress={() => {
                void triggerManualBriefing(dailyRitual.kind);
              }}
              style={styles.ritualChip}>
              <Text style={styles.ritualChipText}>{dailyRitual.title}</Text>
            </Pressable>
          ) : null}
        </View>

        <View style={styles.segmentRow}>
          <Pressable
            testID="activity-tab-tasks"
            onPress={() => setSegment('tasks')}
            style={[styles.segmentBtn, segment === 'tasks' && styles.segmentBtnActive]}>
            <Text style={[styles.segmentText, segment === 'tasks' && styles.segmentTextActive]}>
              Tasks &amp; Reminders
            </Text>
          </Pressable>
          <Pressable
            testID="activity-tab-plans"
            onPress={() => setSegment('plans')}
            style={[styles.segmentBtn, segment === 'plans' && styles.segmentBtnActive]}>
            <Text style={[styles.segmentText, segment === 'plans' && styles.segmentTextActive]}>
              Routines &amp; Plans
            </Text>
          </Pressable>
        </View>
      </View>

      <View style={styles.content}>
        {segment === 'tasks' ? (
          <TasksScreen />
        ) : (
          <ScreenContainer>
            <WorkflowScreen />
          </ScreenContainer>
        )}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: Palette.midnight,
  },
  headerShell: {
    paddingHorizontal: Spacing.lg,
    paddingTop: Spacing.xl,
    paddingBottom: Spacing.sm,
    gap: Spacing.sm,
    backgroundColor: Palette.midnight,
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.sm,
  },
  ritualChip: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: Radii.pill,
    borderWidth: 1,
    borderColor: Palette.navyBorderSubtle,
    backgroundColor: Palette.obsidian,
  },
  ritualChipText: {
    fontSize: 12,
    fontWeight: '600',
    color: Palette.electricBlueBright,
  },
  segmentRow: {
    flexDirection: 'row',
    backgroundColor: Palette.obsidian,
    borderRadius: Radii.sm,
    padding: 3,
    gap: 4,
    borderWidth: 1,
    borderColor: Palette.navyBorderSubtle,
  },
  segmentBtn: {
    flex: 1,
    paddingVertical: 8,
    borderRadius: Radii.sm - 2,
    alignItems: 'center',
  },
  segmentBtnActive: {
    backgroundColor: Palette.navySurface,
  },
  segmentText: {
    fontSize: 13,
    fontWeight: '600',
    color: Palette.textMuted,
  },
  segmentTextActive: {
    color: Palette.textPrimary,
  },
  content: {
    flex: 1,
  },
});
