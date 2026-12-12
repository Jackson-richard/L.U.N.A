import React, { useState } from 'react';
import {
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';

import { createRelativeDeadlineIso } from '@/core/dateTime';
import type {
  CreateTaskInput,
  TaskCategory,
  TaskItem,
  TaskPriority,
  TaskRecurrenceRule,
  UpdateTaskInput,
} from '@/core/types';
import { GlowButton, Palette, Radii, Spacing, Typography } from '@/design';

interface CreateTaskModalProps {
  visible: boolean;
  editingTask?: TaskItem | null;
  onClose: () => void;
  onCreate: (input: CreateTaskInput) => Promise<void>;
  onUpdate?: (id: string, patch: UpdateTaskInput) => Promise<void>;
  onAddSubtask?: (taskId: string, title: string) => Promise<void>;
  onToggleSubtask?: (subtaskId: string) => Promise<void>;
  onDeleteSubtask?: (subtaskId: string) => Promise<void>;
}

type DeadlinePresetId = 'none' | 'in_2h' | 'tonight' | 'tomorrow_morning' | 'custom';
type ReminderPresetId = 'none' | 'at_deadline' | '15m_before' | 'in_15m' | 'custom';

const PRIORITIES: { id: TaskPriority; label: string }[] = [
  { id: 'low', label: 'Low' },
  { id: 'medium', label: 'Medium' },
  { id: 'high', label: 'High' },
  { id: 'critical', label: 'Critical' },
];

const CATEGORIES: { id: TaskCategory; label: string }[] = [
  { id: 'general', label: 'General' },
  { id: 'work', label: 'Work' },
  { id: 'personal', label: 'Personal' },
  { id: 'health', label: 'Health' },
  { id: 'finance', label: 'Finance' },
  { id: 'learning', label: 'Learning' },
];

const DURATIONS: { value: number | null; label: string }[] = [
  { value: null, label: 'None' },
  { value: 15, label: '15m' },
  { value: 30, label: '30m' },
  { value: 45, label: '45m' },
  { value: 60, label: '60m' },
  { value: 90, label: '90m' },
];

const RECURRENCES: { id: TaskRecurrenceRule; label: string }[] = [
  { id: 'none', label: 'One-time' },
  { id: 'daily', label: 'Daily' },
  { id: 'weekdays', label: 'Weekdays' },
  { id: 'weekly', label: 'Weekly' },
  { id: 'monthly', label: 'Monthly' },
];

const DEADLINE_PRESETS: { id: DeadlinePresetId; label: string }[] = [
  { id: 'none', label: 'No Deadline' },
  { id: 'in_2h', label: 'In 2 Hours' },
  { id: 'tonight', label: 'Tonight 8 PM' },
  { id: 'tomorrow_morning', label: 'Tomorrow 9 AM' },
  { id: 'custom', label: 'Custom' },
];

const REMINDER_PRESETS: { id: ReminderPresetId; label: string }[] = [
  { id: 'none', label: 'None' },
  { id: 'at_deadline', label: 'At Deadline' },
  { id: '15m_before', label: '15m Before' },
  { id: 'in_15m', label: 'In 15m' },
  { id: 'custom', label: 'Custom' },
];

function formatInputDate(iso: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  const h = String(d.getHours()).padStart(2, '0');
  const min = String(d.getMinutes()).padStart(2, '0');
  return `${y}-${m}-${day} ${h}:${min}`;
}

function parseCustomDate(value: string, fieldLabel: string): string {
  const normalized = value.trim().replace(' ', 'T');
  const parsed = new Date(normalized);
  if (Number.isNaN(parsed.getTime())) {
    throw new Error(`Enter a valid ${fieldLabel} like 2026-12-05 14:30.`);
  }
  return parsed.toISOString();
}

function resolveDeadlinePreset(preset: DeadlinePresetId, customValue: string): string | null {
  if (preset === 'none') return null;
  if (preset === 'in_2h') return createRelativeDeadlineIso(2);
  if (preset === 'tonight') {
    const d = new Date();
    d.setHours(20, 0, 0, 0);
    if (d.getTime() <= Date.now()) {
      d.setDate(d.getDate() + 1);
    }
    return d.toISOString();
  }
  if (preset === 'tomorrow_morning') {
    const d = new Date();
    d.setDate(d.getDate() + 1);
    d.setHours(9, 0, 0, 0);
    return d.toISOString();
  }
  return parseCustomDate(customValue, 'deadline');
}

function resolveReminderPreset(
  preset: ReminderPresetId,
  customValue: string,
  resolvedDeadline: string | null,
): string | null {
  if (preset === 'none') return null;
  if (preset === 'in_15m') {
    return new Date(Date.now() + 15 * 60 * 1000).toISOString();
  }
  if (preset === 'at_deadline') {
    if (!resolvedDeadline) {
      throw new Error('Select a deadline to set an "At Deadline" reminder.');
    }
    return resolvedDeadline;
  }
  if (preset === '15m_before') {
    if (!resolvedDeadline) {
      throw new Error('Select a deadline to set a "15m Before" reminder.');
    }
    return new Date(new Date(resolvedDeadline).getTime() - 15 * 60 * 1000).toISOString();
  }
  return parseCustomDate(customValue, 'reminder');
}

export function CreateTaskModal(props: CreateTaskModalProps) {
  const { visible, editingTask = null, onClose } = props;
  const formKey = `${editingTask?.id ?? 'new'}-${visible ? 'open' : 'closed'}`;

  return (
    <Modal visible={visible} animationType="slide" transparent onRequestClose={onClose}>
      <TaskModalForm key={formKey} {...props} />
    </Modal>
  );
}

function TaskModalForm({
  editingTask = null,
  onClose,
  onCreate,
  onUpdate,
  onAddSubtask,
  onToggleSubtask,
  onDeleteSubtask,
}: CreateTaskModalProps) {
  const isEditing = Boolean(editingTask);

  const [title, setTitle] = useState(editingTask?.title ?? '');
  const [notes, setNotes] = useState(editingTask?.notes ?? '');
  const [category, setCategory] = useState<TaskCategory>(editingTask?.category ?? 'general');
  const [priority, setPriority] = useState<TaskPriority>(editingTask?.priority ?? 'medium');
  const [estimatedMinutes, setEstimatedMinutes] = useState<number | null>(
    editingTask?.estimatedMinutes ?? null,
  );
  const [recurrenceRule, setRecurrenceRule] = useState<TaskRecurrenceRule>(
    editingTask?.recurrenceRule ?? 'none',
  );
  const [deadlinePreset, setDeadlinePreset] = useState<DeadlinePresetId>(
    editingTask?.deadline ? 'custom' : 'none',
  );
  const [customDeadline, setCustomDeadline] = useState(
    editingTask?.deadline ? formatInputDate(editingTask.deadline) : '',
  );
  const [reminderPreset, setReminderPreset] = useState<ReminderPresetId>(
    editingTask?.reminderAt ? 'custom' : 'none',
  );
  const [customReminder, setCustomReminder] = useState(
    editingTask?.reminderAt ? formatInputDate(editingTask.reminderAt) : '',
  );
  const [draftSubtasks, setDraftSubtasks] = useState<string[]>([]);
  const [newSubtaskText, setNewSubtaskText] = useState('');
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const handleAddDraftSubtask = async () => {
    const trimmed = newSubtaskText.trim();
    if (!trimmed) return;
    if (editingTask && onAddSubtask) {
      try {
        setFormError(null);
        await onAddSubtask(editingTask.id, trimmed);
        setNewSubtaskText('');
      } catch (err) {
        setFormError(err instanceof Error ? err.message : 'Unable to add subtask.');
      }
      return;
    }
    setDraftSubtasks((prev) => [...prev, trimmed]);
    setNewSubtaskText('');
  };

  const handleSave = async () => {
    const trimmedTitle = title.trim();
    if (!trimmedTitle) {
      setFormError('Please enter a task title.');
      return;
    }

    try {
      setFormError(null);
      setSubmitting(true);
      const deadline = resolveDeadlinePreset(deadlinePreset, customDeadline);
      const reminderAt = resolveReminderPreset(reminderPreset, customReminder, deadline);

      if (editingTask && onUpdate) {
        await onUpdate(editingTask.id, {
          title: trimmedTitle,
          notes: notes.trim() || null,
          category,
          priority,
          deadline,
          estimatedMinutes,
          recurrenceRule,
          reminderAt,
        });
      } else {
        await onCreate({
          title: trimmedTitle,
          notes: notes.trim() || null,
          category,
          priority,
          deadline,
          estimatedMinutes,
          recurrenceRule,
          reminderAt,
          subtasks: draftSubtasks,
        });
      }
      onClose();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Unable to save task.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <View style={styles.backdrop}>
        <View style={styles.sheet}>
          <View style={styles.sheetHeader}>
            <Text style={Typography.h2}>{isEditing ? 'Edit Task' : 'New Intelligent Task'}</Text>
            <Pressable onPress={onClose} hitSlop={8} accessibilityLabel="Close task modal">
              <Ionicons name="close" size={22} color={Palette.textSecondary} />
            </Pressable>
          </View>

          <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={styles.formBody}>
            <View style={styles.fieldGroup}>
              <Text style={Typography.caption}>TITLE</Text>
              <TextInput
                testID="create-task-title-input"
                value={title}
                onChangeText={setTitle}
                placeholder="e.g., Prepare sprint architecture review"
                placeholderTextColor={Palette.textMuted}
                style={styles.input}
              />
            </View>

            <View style={styles.fieldGroup}>
              <Text style={Typography.caption}>NOTES (OPTIONAL)</Text>
              <TextInput
                testID="create-task-notes-input"
                value={notes}
                onChangeText={setNotes}
                placeholder="Context or success criteria..."
                placeholderTextColor={Palette.textMuted}
                multiline
                style={[styles.input, styles.notesInput]}
              />
            </View>

            <View style={styles.fieldGroup}>
              <Text style={Typography.caption}>CATEGORY</Text>
              <View style={styles.chipGrid}>
                {CATEGORIES.map((item) => {
                  const selected = category === item.id;
                  return (
                    <Pressable
                      key={item.id}
                      testID={`category-chip-${item.id}`}
                      onPress={() => setCategory(item.id)}
                      style={[styles.chip, selected && styles.chipSelected]}>
                      <Text style={[styles.chipText, selected && styles.chipTextSelected]}>
                        {item.label}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            </View>

            <View style={styles.fieldGroup}>
              <Text style={Typography.caption}>PRIORITY</Text>
              <View style={styles.chipGrid}>
                {PRIORITIES.map((item) => {
                  const selected = priority === item.id;
                  return (
                    <Pressable
                      key={item.id}
                      testID={`priority-chip-${item.id}`}
                      onPress={() => setPriority(item.id)}
                      style={[styles.chip, selected && styles.chipSelected]}>
                      <Text style={[styles.chipText, selected && styles.chipTextSelected]}>
                        {item.label}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            </View>

            <View style={styles.fieldGroup}>
              <Text style={Typography.caption}>ESTIMATED DURATION</Text>
              <View style={styles.chipGrid}>
                {DURATIONS.map((item) => {
                  const selected = estimatedMinutes === item.value;
                  return (
                    <Pressable
                      key={item.label}
                      testID={`duration-chip-${item.value ?? 'none'}`}
                      onPress={() => setEstimatedMinutes(item.value)}
                      style={[styles.chip, selected && styles.chipSelected]}>
                      <Text style={[styles.chipText, selected && styles.chipTextSelected]}>
                        {item.label}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            </View>

            <View style={styles.fieldGroup}>
              <Text style={Typography.caption}>DEADLINE</Text>
              <View style={styles.chipGrid}>
                {DEADLINE_PRESETS.map((preset) => {
                  const selected = deadlinePreset === preset.id;
                  return (
                    <Pressable
                      key={preset.id}
                      testID={`deadline-chip-${preset.id}`}
                      onPress={() => setDeadlinePreset(preset.id)}
                      style={[styles.chip, selected && styles.chipSelected]}>
                      <Text style={[styles.chipText, selected && styles.chipTextSelected]}>
                        {preset.label}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>

              {deadlinePreset === 'custom' ? (
                <TextInput
                  testID="custom-deadline-input"
                  value={customDeadline}
                  onChangeText={setCustomDeadline}
                  placeholder="YYYY-MM-DD HH:mm (e.g. 2026-12-05 14:30)"
                  placeholderTextColor={Palette.textMuted}
                  style={styles.input}
                />
              ) : null}
            </View>

            <View style={styles.fieldGroup}>
              <Text style={Typography.caption}>REMINDER NOTIFICATION</Text>
              <View style={styles.chipGrid}>
                {REMINDER_PRESETS.map((preset) => {
                  const selected = reminderPreset === preset.id;
                  return (
                    <Pressable
                      key={preset.id}
                      testID={`reminder-chip-${preset.id}`}
                      onPress={() => setReminderPreset(preset.id)}
                      style={[styles.chip, selected && styles.chipSelected]}>
                      <Text style={[styles.chipText, selected && styles.chipTextSelected]}>
                        {preset.label}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>

              {reminderPreset === 'custom' ? (
                <TextInput
                  testID="custom-reminder-input"
                  value={customReminder}
                  onChangeText={setCustomReminder}
                  placeholder="YYYY-MM-DD HH:mm (e.g. 2026-12-05 14:00)"
                  placeholderTextColor={Palette.textMuted}
                  style={styles.input}
                />
              ) : null}
            </View>

            <View style={styles.fieldGroup}>
              <Text style={Typography.caption}>RECURRENCE</Text>
              <View style={styles.chipGrid}>
                {RECURRENCES.map((item) => {
                  const selected = recurrenceRule === item.id;
                  return (
                    <Pressable
                      key={item.id}
                      testID={`recurrence-chip-${item.id}`}
                      onPress={() => setRecurrenceRule(item.id)}
                      style={[styles.chip, selected && styles.chipSelected]}>
                      <Text style={[styles.chipText, selected && styles.chipTextSelected]}>
                        {item.label}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            </View>

            <View style={styles.fieldGroup}>
              <Text style={Typography.caption}>SUBTASKS</Text>
              <View style={styles.subtaskInputRow}>
                <TextInput
                  testID="subtask-draft-input"
                  value={newSubtaskText}
                  onChangeText={setNewSubtaskText}
                  onSubmitEditing={() => {
                    void handleAddDraftSubtask();
                  }}
                  placeholder="Add a step..."
                  placeholderTextColor={Palette.textMuted}
                  style={[styles.input, styles.subtaskInputFlex]}
                />
                <Pressable
                  testID="add-subtask-button"
                  onPress={() => {
                    void handleAddDraftSubtask();
                  }}
                  style={styles.addSubtaskBtn}>
                  <Ionicons name="add" size={20} color={Palette.textPrimary} />
                </Pressable>
              </View>

              {editingTask
                ? editingTask.subtasks.map((sub) => (
                    <View key={sub.id} style={styles.subtaskDraftRow}>
                      <Pressable
                        onPress={() => onToggleSubtask?.(sub.id)}
                        style={styles.subtaskToggle}>
                        <Ionicons
                          name={sub.completed ? 'checkbox' : 'square-outline'}
                          size={18}
                          color={sub.completed ? Palette.success : Palette.electricBlue}
                        />
                        <Text
                          style={[
                            Typography.bodySmall,
                            sub.completed && styles.subtaskDoneText,
                          ]}>
                          {sub.title}
                        </Text>
                      </Pressable>
                      <Pressable onPress={() => onDeleteSubtask?.(sub.id)} hitSlop={6}>
                        <Ionicons name="close-circle-outline" size={18} color={Palette.textMuted} />
                      </Pressable>
                    </View>
                  ))
                : draftSubtasks.map((subTitle, index) => (
                    <View key={`${subTitle}-${index}`} style={styles.subtaskDraftRow}>
                      <Text style={Typography.bodySmall}>• {subTitle}</Text>
                      <Pressable
                        onPress={() =>
                          setDraftSubtasks((prev) => prev.filter((_, i) => i !== index))
                        }
                        hitSlop={6}>
                        <Ionicons name="close-circle-outline" size={18} color={Palette.textMuted} />
                      </Pressable>
                    </View>
                  ))}
            </View>

            {formError ? <Text style={styles.errorText}>{formError}</Text> : null}

            <View style={styles.actionsRow}>
              <GlowButton
                label="Cancel"
                variant="secondary"
                onPress={onClose}
                style={styles.actionFlex}
              />
              <GlowButton
                testID="save-task-button"
                label={submitting ? 'Saving...' : isEditing ? 'Save Changes' : 'Save Task'}
                onPress={handleSave}
                disabled={submitting}
                style={styles.actionFlex}
              />
            </View>
          </ScrollView>
        </View>
      </View>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(5, 7, 13, 0.82)',
    justifyContent: 'flex-end',
  },
  sheet: {
    backgroundColor: Palette.navySurface,
    borderTopLeftRadius: Radii.xl,
    borderTopRightRadius: Radii.xl,
    borderWidth: 1,
    borderColor: Palette.navyBorder,
    padding: Spacing.lg,
    maxHeight: '92%',
    gap: Spacing.md,
  },
  sheetHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  formBody: {
    gap: Spacing.md,
    paddingBottom: Spacing.md,
  },
  fieldGroup: {
    gap: Spacing.xs,
  },
  input: {
    backgroundColor: Palette.obsidian,
    borderWidth: 1,
    borderColor: Palette.navyBorder,
    borderRadius: Radii.md,
    paddingHorizontal: Spacing.md,
    paddingVertical: Spacing.sm + 2,
    color: Palette.textPrimary,
    fontSize: 15,
  },
  notesInput: {
    minHeight: 68,
    textAlignVertical: 'top',
  },
  chipGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: Spacing.xs,
  },
  chip: {
    paddingHorizontal: Spacing.sm + 2,
    paddingVertical: Spacing.xs + 1,
    borderRadius: Radii.pill,
    backgroundColor: Palette.obsidian,
    borderWidth: 1,
    borderColor: Palette.navyBorder,
  },
  chipSelected: {
    backgroundColor: Palette.lunarVioletSoft,
    borderColor: Palette.lunarViolet,
  },
  chipText: {
    fontSize: 13,
    fontWeight: '600',
    color: Palette.textSecondary,
  },
  chipTextSelected: {
    color: Palette.textPrimary,
  },
  subtaskInputRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.xs,
  },
  subtaskInputFlex: {
    flex: 1,
  },
  addSubtaskBtn: {
    width: 44,
    height: 44,
    borderRadius: Radii.md,
    backgroundColor: Palette.lunarViolet,
    alignItems: 'center',
    justifyContent: 'center',
  },
  subtaskDraftRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 4,
    paddingHorizontal: Spacing.xs,
    backgroundColor: Palette.obsidian,
    borderRadius: Radii.sm,
  },
  subtaskToggle: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.xs,
    flex: 1,
  },
  subtaskDoneText: {
    textDecorationLine: 'line-through',
    color: Palette.textMuted,
  },
  errorText: {
    fontSize: 13,
    color: '#FB7185',
  },
  actionsRow: {
    flexDirection: 'row',
    gap: Spacing.sm,
    marginTop: Spacing.xs,
  },
  actionFlex: {
    flex: 1,
  },
});
