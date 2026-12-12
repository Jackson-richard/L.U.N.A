import React, { useMemo, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { router } from 'expo-router';

import type { TaskFilter, TaskItem, TaskSortMode } from '@/core/types';
import {
  EmptyStateCard,
  GlowButton,
  Palette,
  ProgressBar,
  Radii,
  ScreenContainer,
  Spacing,
  StatusBadge,
  SurfaceCard,
  Typography,
} from '@/design';
import { CreateTaskModal } from './CreateTaskModal';
import { TaskRow } from './TaskRow';
import { useTasks } from './TasksContext';

const FILTERS: { id: TaskFilter; label: string }[] = [
  { id: 'pending', label: 'Pending' },
  { id: 'overdue', label: 'Overdue' },
  { id: 'completed', label: 'Completed' },
  { id: 'all', label: 'All' },
];

const SORT_MODES: { id: TaskSortMode; label: string }[] = [
  { id: 'smart', label: 'Smart Rank' },
  { id: 'deadline', label: 'Deadline' },
  { id: 'priority', label: 'Priority' },
];

export function TasksScreen() {
  const {
    tasks,
    prioritizedTasks,
    analytics,
    loading,
    error,
    progress,
    createTask,
    updateTask,
    toggleTaskCompletion,
    deleteTask,
    addSubtask,
    toggleSubtask,
    deleteSubtask,
    snoozeTaskReminder,
    cancelTaskReminder,
    getFilteredTasks,
  } = useTasks();

  const [filter, setFilter] = useState<TaskFilter>('pending');
  const [sortMode, setSortMode] = useState<TaskSortMode>('smart');
  const [modalVisible, setModalVisible] = useState(false);
  const [editingTaskId, setEditingTaskId] = useState<string | null>(null);

  const visibleTasks = useMemo(
    () => getFilteredTasks(filter, sortMode),
    [filter, getFilteredTasks, sortMode],
  );

  const reasonById = useMemo(() => {
    const map = new Map<string, string>();
    for (const item of prioritizedTasks) {
      map.set(item.task.id, item.reason);
    }
    return map;
  }, [prioritizedTasks]);

  const editingTask: TaskItem | null = useMemo(
    () => (editingTaskId ? tasks.find((t) => t.id === editingTaskId) ?? null : null),
    [editingTaskId, tasks],
  );

  const maxWeeklyCount = useMemo(
    () => Math.max(1, ...analytics.weekly.dailyBreakdown.map((d) => d.completedCount)),
    [analytics.weekly.dailyBreakdown],
  );

  return (
    <ScreenContainer>
      <View style={styles.headerRow}>
        <View style={styles.titleBlock}>
          <Text style={Typography.caption}>INTELLIGENT TASK ENGINE</Text>
          <Text style={Typography.h1}>Tasks & Analytics</Text>
        </View>
        <View style={styles.headerActions}>
          <Pressable
            testID="tasks-open-workflows-button"
            onPress={() => router.push('/workflows')}
            style={styles.workflowNavChip}>
            <Ionicons name="git-branch-outline" size={14} color={Palette.lunarVioletBright} />
            <Text style={styles.workflowNavText}>Workflows</Text>
          </Pressable>
          <StatusBadge label="SQLite + Alarms" tone="success" />
        </View>
      </View>

      {/* Daily & Weekly Productivity Analytics */}
      <SurfaceCard variant="elevated" style={styles.progressCard}>
        <View style={styles.statsRow}>
          <View style={styles.statBox}>
            <Text style={styles.statValue}>{progress.pending}</Text>
            <Text style={Typography.caption}>PENDING</Text>
          </View>
          <View style={styles.statDivider} />
          <View style={styles.statBox}>
            <Text style={[styles.statValue, progress.overdue > 0 && styles.overdueValue]}>
              {progress.overdue}
            </Text>
            <Text style={Typography.caption}>OVERDUE</Text>
          </View>
          <View style={styles.statDivider} />
          <View style={styles.statBox}>
            <Text style={styles.statValue}>{analytics.daily.completedToday}</Text>
            <Text style={Typography.caption}>TODAY</Text>
          </View>
          <View style={styles.statDivider} />
          <View style={styles.statBox}>
            <Text style={styles.statValue}>{analytics.weekly.streakDays}d</Text>
            <Text style={Typography.caption}>STREAK</Text>
          </View>
        </View>

        <ProgressBar
          completed={progress.completed}
          total={progress.total}
          label={`Overall Completion · ${analytics.daily.completedMinutesToday}/${analytics.daily.plannedMinutesToday}m focus today`}
        />

        <View style={styles.weeklySection}>
          <View style={styles.weeklyHeader}>
            <Text style={Typography.caption}>7-DAY COMPLETION VELOCITY</Text>
            <Text style={styles.weeklyTotal}>{analytics.weekly.totalCompleted7d} completed</Text>
          </View>
          <View style={styles.barChartRow}>
            {analytics.weekly.dailyBreakdown.map((day) => {
              const heightRatio = day.completedCount / maxWeeklyCount;
              const barHeight = Math.max(6, Math.round(heightRatio * 34));
              return (
                <View key={day.dateKey} style={styles.barColumn}>
                  <Text style={styles.barValue}>{day.completedCount}</Text>
                  <View style={styles.barTrack}>
                    <View
                      style={[
                        styles.barFill,
                        { height: barHeight },
                        day.completedCount === 0 && styles.barFillEmpty,
                      ]}
                    />
                  </View>
                  <Text style={styles.barLabel}>{day.label}</Text>
                </View>
              );
            })}
          </View>
        </View>
      </SurfaceCard>

      {/* Filters + Add Task */}
      <View style={styles.controlsRow}>
        <View style={styles.filterGroup}>
          {FILTERS.map((item) => {
            const active = filter === item.id;
            return (
              <Pressable
                key={item.id}
                testID={`task-filter-${item.id}`}
                onPress={() => setFilter(item.id)}
                style={[styles.filterPill, active && styles.filterPillActive]}>
                <Text style={[styles.filterLabel, active && styles.filterLabelActive]}>
                  {item.label}
                </Text>
              </Pressable>
            );
          })}
        </View>

        <GlowButton
          testID="open-create-task-button"
          label="New Task"
          onPress={() => {
            setEditingTaskId(null);
            setModalVisible(true);
          }}
          icon={<Ionicons name="add" size={18} color={Palette.textPrimary} />}
        />
      </View>

      {/* Sort Controls */}
      <View style={styles.sortRow}>
        <Text style={Typography.caption}>SORT BY</Text>
        <View style={styles.sortChips}>
          {SORT_MODES.map((mode) => {
            const active = sortMode === mode.id;
            return (
              <Pressable
                key={mode.id}
                testID={`task-sort-${mode.id}`}
                onPress={() => setSortMode(mode.id)}
                style={[styles.sortChip, active && styles.sortChipActive]}>
                <Text style={[styles.sortText, active && styles.sortTextActive]}>
                  {mode.label}
                </Text>
              </Pressable>
            );
          })}
        </View>
      </View>

      {error ? (
        <SurfaceCard style={styles.errorCard}>
          <Text style={styles.errorText}>{error}</Text>
        </SurfaceCard>
      ) : null}

      {loading ? (
        <View style={styles.loadingState}>
          <ActivityIndicator color={Palette.electricBlue} />
          <Text style={Typography.bodySmall}>Loading local SQLite tasks...</Text>
        </View>
      ) : visibleTasks.length === 0 ? (
        <EmptyStateCard
          icon={<Ionicons name="checkbox-outline" size={24} color={Palette.electricBlue} />}
          badgeLabel={tasks.length === 0 ? 'SQLite Ready' : 'Filter Empty'}
          title={tasks.length === 0 ? 'No local tasks created yet' : `No ${filter} tasks`}
          description={
            tasks.length === 0
              ? 'Tap "New Task" to add tasks with categories, subtasks, recurrence, and reminders.'
              : 'Switch filters or create a new task to populate this view.'
          }
        />
      ) : (
        <View style={styles.list}>
          {visibleTasks.map((task) => (
            <TaskRow
              key={task.id}
              task={task}
              priorityReason={reasonById.get(task.id)}
              onToggle={toggleTaskCompletion}
              onEdit={(item) => {
                setEditingTaskId(item.id);
                setModalVisible(true);
              }}
              onToggleSubtask={toggleSubtask}
              onSnooze={snoozeTaskReminder}
              onCancelReminder={cancelTaskReminder}
              onDelete={deleteTask}
            />
          ))}
        </View>
      )}

      <CreateTaskModal
        visible={modalVisible}
        editingTask={editingTask}
        onClose={() => {
          setModalVisible(false);
          setEditingTaskId(null);
        }}
        onCreate={async (input) => {
          await createTask(input);
        }}
        onUpdate={async (id, patch) => {
          await updateTask(id, patch);
        }}
        onAddSubtask={addSubtask}
        onToggleSubtask={toggleSubtask}
        onDeleteSubtask={deleteSubtask}
      />
    </ScreenContainer>
  );
}

const styles = StyleSheet.create({
  headerRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: Spacing.sm,
  },
  titleBlock: {
    gap: 2,
  },
  progressCard: {
    gap: Spacing.md,
  },
  statsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  statBox: {
    flex: 1,
    alignItems: 'center',
    gap: 2,
  },
  statValue: {
    ...Typography.h1,
    color: Palette.textPrimary,
  },
  overdueValue: {
    color: '#FB7185',
  },
  statDivider: {
    width: 1,
    height: 28,
    backgroundColor: Palette.navyBorder,
  },
  weeklySection: {
    gap: Spacing.xs,
    borderTopWidth: 1,
    borderTopColor: Palette.navyBorderSubtle,
    paddingTop: Spacing.sm,
  },
  weeklyHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  weeklyTotal: {
    fontSize: 12,
    fontWeight: '600',
    color: Palette.electricBlueBright,
  },
  barChartRow: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    justifyContent: 'space-between',
    paddingTop: 4,
  },
  barColumn: {
    flex: 1,
    alignItems: 'center',
    gap: 4,
  },
  barValue: {
    fontSize: 10,
    color: Palette.textMuted,
  },
  barTrack: {
    width: 16,
    height: 36,
    borderRadius: Radii.sm,
    backgroundColor: Palette.obsidian,
    justifyContent: 'flex-end',
    overflow: 'hidden',
  },
  barFill: {
    width: '100%',
    borderRadius: Radii.sm,
    backgroundColor: Palette.lunarViolet,
  },
  barFillEmpty: {
    backgroundColor: Palette.navyBorder,
  },
  barLabel: {
    fontSize: 10,
    fontWeight: '600',
    color: Palette.textSecondary,
  },
  controlsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    flexWrap: 'wrap',
    gap: Spacing.sm,
  },
  filterGroup: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    backgroundColor: Palette.navySurface,
    borderRadius: Radii.pill,
    borderWidth: 1,
    borderColor: Palette.navyBorderSubtle,
    padding: 4,
    gap: 4,
  },
  filterPill: {
    paddingHorizontal: Spacing.sm,
    paddingVertical: 7,
    borderRadius: Radii.pill,
  },
  filterPillActive: {
    backgroundColor: Palette.navyHighlight,
  },
  filterLabel: {
    fontSize: 12,
    fontWeight: '600',
    color: Palette.textMuted,
  },
  filterLabelActive: {
    color: Palette.textPrimary,
  },
  sortRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.sm,
  },
  sortChips: {
    flexDirection: 'row',
    gap: Spacing.xs,
  },
  sortChip: {
    paddingHorizontal: Spacing.sm,
    paddingVertical: 5,
    borderRadius: Radii.pill,
    backgroundColor: Palette.navySurface,
    borderWidth: 1,
    borderColor: Palette.navyBorderSubtle,
  },
  sortChipActive: {
    borderColor: Palette.electricBlue,
    backgroundColor: Palette.electricBlueSoft,
  },
  sortText: {
    fontSize: 12,
    fontWeight: '600',
    color: Palette.textMuted,
  },
  sortTextActive: {
    color: Palette.electricBlueBright,
  },
  list: {
    gap: Spacing.sm,
  },
  loadingState: {
    alignItems: 'center',
    paddingVertical: Spacing.xl,
    gap: Spacing.xs,
  },
  errorCard: {
    borderColor: 'rgba(244, 63, 94, 0.45)',
  },
  errorText: {
    color: '#FB7185',
    fontSize: 13,
  },
  headerActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.xs,
  },
  workflowNavChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: Spacing.sm,
    paddingVertical: 5,
    borderRadius: Radii.pill,
    backgroundColor: Palette.lunarVioletSoft,
    borderWidth: 1,
    borderColor: Palette.lunarViolet,
  },
  workflowNavText: {
    fontSize: 12,
    fontWeight: '600',
    color: Palette.textPrimary,
  },
});
