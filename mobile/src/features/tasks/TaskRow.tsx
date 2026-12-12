import React, { useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';

import { formatDeadlineLabel, isOverdueDeadline } from '@/core/dateTime';
import type { TaskItem, TaskPriority } from '@/core/types';
import { Palette, Radii, Spacing, StatusBadge, Typography, type BadgeTone } from '@/design';

interface TaskRowProps {
  task: TaskItem;
  priorityReason?: string;
  onToggle: (id: string) => void;
  onEdit: (task: TaskItem) => void;
  onToggleSubtask: (subtaskId: string) => void;
  onSnooze: (id: string, minutes: number) => void;
  onCancelReminder: (id: string) => void;
  onDelete: (id: string) => void;
}

const PRIORITY_BADGES: Record<TaskPriority, { label: string; tone: BadgeTone }> = {
  critical: { label: 'Critical', tone: 'danger' },
  high: { label: 'High', tone: 'warning' },
  medium: { label: 'Medium', tone: 'blue' },
  low: { label: 'Low', tone: 'neutral' },
};

export function TaskRow({
  task,
  priorityReason,
  onToggle,
  onEdit,
  onToggleSubtask,
  onSnooze,
  onCancelReminder,
  onDelete,
}: TaskRowProps) {
  const [subtasksExpanded, setSubtasksExpanded] = useState(task.subtasks.length <= 3);
  const isCompleted = task.status === 'completed';
  const overdue = isOverdueDeadline(task.deadline, task.status);
  const priorityMeta = PRIORITY_BADGES[task.priority];
  const completedSubtasks = task.subtasks.filter((s) => s.completed).length;

  return (
    <View
      style={[
        styles.container,
        overdue && styles.containerOverdue,
        isCompleted && styles.containerCompleted,
      ]}>
      <View style={styles.topRow}>
        <Pressable
          testID={`task-toggle-${task.id}`}
          onPress={() => onToggle(task.id)}
          accessibilityRole="checkbox"
          accessibilityState={{ checked: isCompleted }}
          accessibilityLabel={`Mark ${task.title} as ${isCompleted ? 'pending' : 'completed'}`}
          hitSlop={8}
          style={styles.checkHit}>
          <Ionicons
            name={isCompleted ? 'checkmark-circle' : 'ellipse-outline'}
            size={24}
            color={
              isCompleted
                ? Palette.success
                : overdue
                  ? Palette.danger
                  : Palette.electricBlue
            }
          />
        </Pressable>

        <Pressable style={styles.body} onPress={() => onEdit(task)}>
          <View style={styles.titleLine}>
            <Text style={[Typography.h3, styles.titleFlex, isCompleted && styles.completedTitle]}>
              {task.title}
            </Text>
            <Ionicons name="create-outline" size={16} color={Palette.textMuted} />
          </View>

          {task.notes ? (
            <Text numberOfLines={2} style={Typography.bodySmall}>
              {task.notes}
            </Text>
          ) : null}

          <View style={styles.metaRow}>
            <StatusBadge label={priorityMeta.label} tone={priorityMeta.tone} />
            {overdue ? <StatusBadge label="Overdue" tone="danger" /> : null}
            <StatusBadge label={task.category.toUpperCase()} tone="neutral" />
            {task.recurrenceRule !== 'none' ? (
              <StatusBadge label={task.recurrenceRule.toUpperCase()} tone="violet" />
            ) : null}
            {task.estimatedMinutes ? (
              <Text style={styles.metaChip}>~{task.estimatedMinutes}m</Text>
            ) : null}
          </View>

          <View style={styles.metaRow}>
            <View style={styles.deadlineChip}>
              <Ionicons
                name="time-outline"
                size={13}
                color={overdue ? '#FB7185' : Palette.textMuted}
              />
              <Text style={[styles.deadlineText, overdue && styles.overdueText]}>
                {formatDeadlineLabel(task.deadline)}
              </Text>
            </View>

            {task.reminderAt ? (
              <View style={styles.deadlineChip}>
                <Ionicons name="notifications-outline" size={13} color={Palette.electricBlue} />
                <Text style={styles.reminderText}>
                  {task.snoozedUntil ? 'Snoozed: ' : 'Alert: '}
                  {formatDeadlineLabel(task.reminderAt)}
                </Text>
              </View>
            ) : null}
          </View>

          {priorityReason && !isCompleted ? (
            <Text style={styles.reasonText}>{priorityReason}</Text>
          ) : null}
        </Pressable>

        <Pressable
          testID={`task-delete-${task.id}`}
          onPress={() => onDelete(task.id)}
          accessibilityRole="button"
          accessibilityLabel={`Delete ${task.title}`}
          hitSlop={8}
          style={({ pressed }) => [styles.deleteButton, pressed && styles.pressed]}>
          <Ionicons name="trash-outline" size={18} color={Palette.textMuted} />
        </Pressable>
      </View>

      {task.subtasks.length > 0 ? (
        <View style={styles.subtasksBlock}>
          <Pressable
            onPress={() => setSubtasksExpanded((prev) => !prev)}
            style={styles.subtasksHeader}>
            <Text style={styles.subtasksLabel}>
              Subtasks ({completedSubtasks}/{task.subtasks.length})
            </Text>
            <Ionicons
              name={subtasksExpanded ? 'chevron-up' : 'chevron-down'}
              size={15}
              color={Palette.textMuted}
            />
          </Pressable>

          {subtasksExpanded
            ? task.subtasks.map((sub) => (
                <Pressable
                  key={sub.id}
                  testID={`subtask-toggle-${sub.id}`}
                  onPress={() => onToggleSubtask(sub.id)}
                  style={styles.subtaskItem}>
                  <Ionicons
                    name={sub.completed ? 'checkbox' : 'square-outline'}
                    size={16}
                    color={sub.completed ? Palette.success : Palette.textSecondary}
                  />
                  <Text
                    style={[
                      styles.subtaskText,
                      sub.completed && styles.completedTitle,
                    ]}>
                    {sub.title}
                  </Text>
                </Pressable>
              ))
            : null}
        </View>
      ) : null}

      {!isCompleted ? (
        <View style={styles.actionsBar}>
          <Pressable
            testID={`task-snooze-15-${task.id}`}
            onPress={() => onSnooze(task.id, 15)}
            style={styles.actionPill}>
            <Ionicons name="alarm-outline" size={13} color={Palette.electricBlueBright} />
            <Text style={styles.actionPillText}>Snooze 15m</Text>
          </Pressable>
          <Pressable
            testID={`task-snooze-60-${task.id}`}
            onPress={() => onSnooze(task.id, 60)}
            style={styles.actionPill}>
            <Text style={styles.actionPillText}>+1h</Text>
          </Pressable>
          {task.reminderAt ? (
            <Pressable
              testID={`task-cancel-reminder-${task.id}`}
              onPress={() => onCancelReminder(task.id)}
              style={styles.actionPill}>
              <Ionicons name="notifications-off-outline" size={13} color={Palette.textSecondary} />
              <Text style={styles.actionPillMuted}>Clear Alert</Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    gap: Spacing.sm,
    padding: Spacing.md,
    borderRadius: Radii.lg,
    backgroundColor: Palette.navySurface,
    borderWidth: 1,
    borderColor: Palette.navyBorderSubtle,
  },
  containerOverdue: {
    borderColor: 'rgba(244, 63, 94, 0.45)',
  },
  containerCompleted: {
    opacity: 0.72,
    backgroundColor: Palette.obsidian,
  },
  topRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: Spacing.sm,
  },
  checkHit: {
    paddingTop: 2,
  },
  body: {
    flex: 1,
    gap: Spacing.xs,
  },
  titleLine: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.xs,
  },
  titleFlex: {
    flex: 1,
  },
  completedTitle: {
    textDecorationLine: 'line-through',
    color: Palette.textMuted,
  },
  metaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: Spacing.xs,
  },
  metaChip: {
    fontSize: 11,
    fontWeight: '600',
    color: Palette.textSecondary,
  },
  deadlineChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  deadlineText: {
    fontSize: 12,
    color: Palette.textSecondary,
  },
  overdueText: {
    color: '#FB7185',
    fontWeight: '600',
  },
  reminderText: {
    fontSize: 12,
    color: Palette.electricBlueBright,
  },
  reasonText: {
    fontSize: 11,
    color: Palette.lunarVioletBright,
    fontWeight: '500',
  },
  subtasksBlock: {
    marginLeft: 34,
    paddingTop: Spacing.xs,
    borderTopWidth: 1,
    borderTopColor: Palette.navyBorderSubtle,
    gap: 6,
  },
  subtasksHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  subtasksLabel: {
    fontSize: 11,
    fontWeight: '700',
    color: Palette.textMuted,
    textTransform: 'uppercase',
    letterSpacing: 0.4,
  },
  subtaskItem: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.xs,
    paddingVertical: 2,
  },
  subtaskText: {
    fontSize: 13,
    color: Palette.textPrimary,
    flex: 1,
  },
  actionsBar: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: Spacing.xs,
    marginLeft: 34,
  },
  actionPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: Spacing.sm,
    paddingVertical: 5,
    borderRadius: Radii.pill,
    backgroundColor: Palette.obsidian,
    borderWidth: 1,
    borderColor: Palette.navyBorder,
  },
  actionPillText: {
    fontSize: 11,
    fontWeight: '600',
    color: Palette.electricBlueBright,
  },
  actionPillMuted: {
    fontSize: 11,
    fontWeight: '600',
    color: Palette.textSecondary,
  },
  deleteButton: {
    padding: 4,
  },
  pressed: {
    opacity: 0.6,
  },
});
