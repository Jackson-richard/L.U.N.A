import React, { useEffect, useMemo, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { router } from 'expo-router';

import { AppConfig } from '@/core/config';
import {
  formatDeadlineLabel,
  formatDisplayDate,
  getTimeGreeting,
  isOverdueDeadline,
} from '@/core/dateTime';
import type { PrioritizedTask, TaskItem, TaskPriority } from '@/core/types';
import {
  GlowButton,
  Palette,
  ProgressBar,
  Radii,
  ScreenContainer,
  SectionHeader,
  Spacing,
  StatusBadge,
  SurfaceCard,
  Typography,
  type BadgeTone,
} from '@/design';
import { proactiveEngine } from '@/engines/proactive/proactiveEngine';
import { workflowEngine } from '@/engines/workflow/workflowEngine';
import { VoiceOrb } from '@/features/luna/VoiceOrb';
import { useTasks } from '@/features/tasks/TasksContext';

const PRIORITY_TONE: Record<TaskPriority, BadgeTone> = {
  critical: 'danger',
  high: 'warning',
  medium: 'blue',
  low: 'neutral',
};

function TaskPreviewRow({
  item,
  onToggle,
  onSnooze,
}: {
  item: PrioritizedTask;
  onToggle: (id: string) => void;
  onSnooze: (id: string, minutes: number) => void;
}) {
  const { task, reason, isOverdue } = item;
  return (
    <View style={[styles.taskRow, isOverdue && styles.taskRowOverdue]}>
      <Pressable
        onPress={() => onToggle(task.id)}
        accessibilityRole="button"
        accessibilityLabel={`Toggle completion for ${task.title}`}
        hitSlop={6}>
        <Ionicons
          name={task.status === 'completed' ? 'checkmark-circle' : 'ellipse-outline'}
          size={22}
          color={
            task.status === 'completed'
              ? Palette.success
              : isOverdue
                ? Palette.danger
                : Palette.electricBlue
          }
        />
      </Pressable>
      <View style={styles.taskRowBody}>
        <Text numberOfLines={1} style={Typography.h3}>
          {task.title}
        </Text>
        <Text style={[Typography.bodySmall, isOverdue && styles.overdueText]}>
          {formatDeadlineLabel(task.deadline)}
          {task.estimatedMinutes ? ` · ~${task.estimatedMinutes}m` : ''}
        </Text>
        <Text style={styles.reasonLabel}>{reason}</Text>
      </View>
      <View style={styles.rowActions}>
        <StatusBadge
          label={isOverdue ? 'OVERDUE' : task.priority.toUpperCase()}
          tone={isOverdue ? 'danger' : PRIORITY_TONE[task.priority]}
        />
        <Pressable
          onPress={() => onSnooze(task.id, 15)}
          hitSlop={6}
          accessibilityLabel={`Snooze ${task.title} for 15 minutes`}
          style={styles.miniSnoozeBtn}>
          <Ionicons name="alarm-outline" size={14} color={Palette.electricBlueBright} />
        </Pressable>
      </View>
    </View>
  );
}

function UpcomingDeadlineRow({
  task,
  onToggle,
}: {
  task: TaskItem;
  onToggle: (id: string) => void;
}) {
  const overdue = isOverdueDeadline(task.deadline, task.status);
  return (
    <Pressable
      onPress={() => onToggle(task.id)}
      style={({ pressed }) => [styles.taskRow, pressed && styles.pressed]}>
      <Ionicons
        name="calendar-outline"
        size={18}
        color={overdue ? '#FB7185' : Palette.electricBlue}
      />
      <View style={styles.taskRowBody}>
        <Text numberOfLines={1} style={Typography.h3}>
          {task.title}
        </Text>
        <Text style={[Typography.bodySmall, overdue && styles.overdueText]}>
          {formatDeadlineLabel(task.deadline)}
        </Text>
      </View>
      <StatusBadge label={task.category.toUpperCase()} tone="neutral" />
    </Pressable>
  );
}

export function HomeDashboard() {
  const {
    tasks,
    prioritizedTasks,
    analytics,
    progress,
    dailyRitual,
    recentEvents,
    proactiveInterventions,
    backgroundHealth,
    toggleTaskCompletion,
    snoozeTaskReminder,
    dismissIntervention,
    disableProactiveCategory,
    triggerManualBriefing,
  } = useTasks();

  const [activeWorkflowCount, setActiveWorkflowCount] = useState(0);

  useEffect(() => {
    void workflowEngine
      .listWorkflows()
      .then((list) => {
        setActiveWorkflowCount(
          list.filter(
            (w) =>
              w.status === 'RUNNING' || w.status === 'READY' || w.status === 'AWAITING_APPROVAL',
          ).length,
        );
      })
      .catch(() => undefined);
  }, [tasks.length]);

  const now = useMemo(() => {
    void tasks;
    return new Date();
  }, [tasks]);
  const greeting = getTimeGreeting(now);
  const dateLabel = formatDisplayDate(now);

  const pendingTasks = useMemo(
    () => tasks.filter((task) => task.status === 'pending'),
    [tasks],
  );

  const upcomingTasks = useMemo(
    () =>
      [...pendingTasks]
        .filter((task) => Boolean(task.deadline))
        .sort(
          (a, b) =>
            new Date(a.deadline ?? 0).getTime() - new Date(b.deadline ?? 0).getTime(),
        )
        .slice(0, 3),
    [pendingTasks],
  );

  const suggestion = useMemo(
    () =>
      proactiveEngine.getLatestSuggestion(
        pendingTasks.length,
        now,
        prioritizedTasks,
        analytics,
      ),
    [analytics, now, pendingTasks.length, prioritizedTasks],
  );

  return (
    <ScreenContainer>
      {/* Top Hero Header */}
      <View style={styles.heroHeader}>
        <View style={styles.heroText}>
          <Text style={Typography.caption}>{dateLabel}</Text>
          <Text style={Typography.display}>
            {greeting}, {AppConfig.companionDefaultUserLabel}
          </Text>
        </View>
        <StatusBadge
          label={backgroundHealth.serviceRunning ? 'Standby On' : `v${AppConfig.appVersion}`}
          tone={backgroundHealth.serviceRunning ? 'success' : 'blue'}
        />
      </View>

      {/* Holographic LUNA Core & Quick Companion Interaction CTA */}
      <SurfaceCard variant="accentViolet" style={styles.voiceHeroCard}>
        <View style={styles.voiceHeroTop}>
          <VoiceOrb
            compact
            hideLabel
            state={backgroundHealth.serviceRunning ? 'STANDBY' : 'IDLE'}
            onPress={() => router.push('/luna')}
          />
          <View style={styles.voiceHeroCopy}>
            <Text style={Typography.h2}>Talk to L.U.N.A.</Text>
            <Text style={Typography.bodySmall}>
              {backgroundHealth.serviceRunning
                ? 'Hey LUNA standby active · Tap core to talk'
                : 'Gemini AI & Fish Audio ready · Offline tasks protected'}
            </Text>
          </View>
        </View>
        <GlowButton
          testID="home-quick-voice-button"
          label="Open L.U.N.A. Companion"
          onPress={() => router.push('/luna')}
          icon={<Ionicons name="sparkles" size={18} color={Palette.textPrimary} />}
        />
      </SurfaceCard>

      {/* Daily & Weekly Progress Indicator */}
      <SurfaceCard variant="elevated" style={styles.sectionCard}>
        <SectionHeader
          title="Daily & Weekly Progress"
          subtitle={`${analytics.daily.completedToday} completed today · ${analytics.weekly.totalCompleted7d} this week · ${analytics.weekly.streakDays}d streak`}
          actionLabel="Analytics"
          onActionPress={() => router.push('/tasks')}
        />
        <ProgressBar
          completed={progress.completed}
          total={progress.total}
          label={
            progress.overdue > 0
              ? `${progress.overdue} overdue · ${progress.pending} pending`
              : `${progress.pending} pending · ${progress.completed} completed`
          }
        />
      </SurfaceCard>

      {/* Morning Briefing / Evening Review */}
      {dailyRitual ? (
        <SurfaceCard variant="accentBlue" style={styles.sectionCard}>
          <View style={styles.suggestionHeader}>
            <View style={styles.suggestionTitleRow}>
              <Ionicons
                name={dailyRitual.kind === 'morning_briefing' ? 'sunny-outline' : 'moon-outline'}
                size={18}
                color={Palette.electricBlueBright}
              />
              <Text style={Typography.h3}>{dailyRitual.title}</Text>
            </View>
            <StatusBadge label="Scheduled Ritual" tone="blue" />
          </View>
          <Text style={Typography.bodySmall}>{dailyRitual.summary}</Text>
          <View style={styles.highlightsRow}>
            {dailyRitual.highlights.map((hl) => (
              <View key={hl} style={styles.highlightChip}>
                <Text style={styles.highlightText}>{hl}</Text>
              </View>
            ))}
          </View>
          <GlowButton
            testID="home-speak-ritual-button"
            label={`Speak ${dailyRitual.title}`}
            variant="secondary"
            onPress={() => {
              void triggerManualBriefing(dailyRitual.kind);
            }}
            icon={<Ionicons name="volume-high-outline" size={16} color={Palette.textPrimary} />}
          />
        </SurfaceCard>
      ) : null}

      {/* LUNA's Real Intelligence Suggestion */}
      <SurfaceCard variant="accentBlue" style={styles.sectionCard}>
        <View style={styles.suggestionHeader}>
          <View style={styles.suggestionTitleRow}>
            <Ionicons name="planet-outline" size={18} color={Palette.electricBlueBright} />
            <Text style={Typography.h3}>LUNA&apos;s Latest Suggestion</Text>
          </View>
          <StatusBadge
            label={suggestion.category === 'alert' ? 'Overdue Alert' : 'Task Intelligence'}
            tone={suggestion.category === 'alert' ? 'danger' : 'violet'}
          />
        </View>
        <Text style={styles.suggestionHeadline}>{suggestion.title}</Text>
        <Text style={Typography.bodySmall}>{suggestion.message}</Text>
      </SurfaceCard>

      {/* Phase 7: Workflow & Action Execution Hub Entry */}
      <SurfaceCard variant="accentViolet" style={styles.sectionCard}>
        <SectionHeader
          title="Workflow Automation Hub"
          subtitle={`${activeWorkflowCount} active/awaiting · Plan goals, approve schedules, and track execution`}
          actionLabel="Open Hub"
          onActionPress={() => router.push('/workflows')}
        />
        <View style={styles.ritualQuickRow}>
          <GlowButton
            testID="home-open-workflows-button"
            label="Open Workflows & Templates"
            variant="secondary"
            onPress={() => router.push('/workflows')}
            icon={<Ionicons name="git-branch-outline" size={16} color={Palette.textPrimary} />}
          />
          {!dailyRitual ? (
            <View style={styles.ritualActionsInline}>
              <Pressable
                onPress={() => void triggerManualBriefing('morning_briefing')}
                style={styles.ritualMiniBtn}>
                <Text style={styles.ritualMiniText}>Morning Briefing</Text>
              </Pressable>
              <Pressable
                onPress={() => void triggerManualBriefing('evening_review')}
                style={styles.ritualMiniBtn}>
                <Text style={styles.ritualMiniText}>Evening Review</Text>
              </Pressable>
            </View>
          ) : null}
        </View>
      </SurfaceCard>

      {/* Smart Prioritized Focus Queue */}
      <SurfaceCard style={styles.sectionCard}>
        <SectionHeader
          title="Priority Focus Queue"
          subtitle="Ranked by deadline urgency, priority, and duration"
          actionLabel="Manage"
          onActionPress={() => router.push('/tasks')}
        />
        {prioritizedTasks.length === 0 ? (
          <Text style={Typography.bodySmall}>
            Your pending queue is empty. Create a task to engage intelligent ranking.
          </Text>
        ) : (
          <View style={styles.listGap}>
            {prioritizedTasks.slice(0, 4).map((item) => (
              <TaskPreviewRow
                key={item.task.id}
                item={item}
                onToggle={toggleTaskCompletion}
                onSnooze={snoozeTaskReminder}
              />
            ))}
          </View>
        )}
      </SurfaceCard>

      {/* Upcoming Deadlines */}
      <SurfaceCard style={styles.sectionCard}>
        <SectionHeader
          title="Upcoming Deadlines"
          subtitle={`${recentEvents.length} recent task events persisted`}
          actionLabel="View All"
          onActionPress={() => router.push('/tasks')}
        />
        {upcomingTasks.length === 0 ? (
          <Text style={Typography.bodySmall}>
            No upcoming deadlines scheduled. Add a deadline from the Tasks tab.
          </Text>
        ) : (
          <View style={styles.listGap}>
            {upcomingTasks.map((task) => (
              <UpcomingDeadlineRow
                key={task.id}
                task={task}
                onToggle={toggleTaskCompletion}
              />
            ))}
          </View>
        )}
      </SurfaceCard>

      {/* Proactive Companion Activity History */}
      <SurfaceCard testID="home-proactive-history-card" style={styles.sectionCard}>
        <SectionHeader
          title="Proactive Companion Activity"
          subtitle="Why LUNA reached out, delivery channel, and controls"
          actionLabel="Settings"
          onActionPress={() => router.push('/settings')}
        />
        {proactiveInterventions.length === 0 ? (
          <Text style={Typography.bodySmall}>
            No proactive interventions logged yet today. Briefings, deadlines, and overdue follow-ups appear here.
          </Text>
        ) : (
          <View style={styles.listGap}>
            {proactiveInterventions.slice(0, 5).map((item) => (
              <View key={item.id} style={styles.proactiveItemCard}>
                <View style={styles.suggestionHeader}>
                  <StatusBadge
                    label={`${item.priority} · ${item.channel.toUpperCase()}`}
                    tone={
                      item.priority === 'CRITICAL' || item.priority === 'HIGH'
                        ? 'danger'
                        : item.channel === 'voice'
                          ? 'violet'
                          : 'blue'
                    }
                  />
                  <Text style={styles.timestampMicro}>
                    {item.status.toUpperCase()} ·{' '}
                    {new Date(item.createdAt).toLocaleTimeString('en-US', {
                      hour: 'numeric',
                      minute: '2-digit',
                    })}
                  </Text>
                </View>
                <Text style={styles.reasonLabel}>Why: {item.reason}</Text>
                {item.message ? <Text style={Typography.bodySmall}>{item.message}</Text> : null}
                <View style={styles.proactiveActionRow}>
                  {item.status !== 'dismissed' ? (
                    <Pressable
                      testID={`home-dismiss-intervention-${item.id}`}
                      onPress={() => {
                        void dismissIntervention(item.id);
                      }}
                      style={styles.microBtn}>
                      <Text style={styles.microBtnText}>Dismiss</Text>
                    </Pressable>
                  ) : null}
                  <Pressable
                    testID={`home-mute-category-${item.category}`}
                    onPress={() => {
                      void disableProactiveCategory(item.category);
                    }}
                    style={styles.microBtn}>
                    <Text style={styles.microBtnText}>
                      Mute {item.category.replace(/_/g, ' ')}
                    </Text>
                  </Pressable>
                </View>
              </View>
            ))}
          </View>
        )}
      </SurfaceCard>
    </ScreenContainer>
  );
}

const styles = StyleSheet.create({
  heroHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
    gap: Spacing.sm,
    flexWrap: 'wrap',
  },
  heroText: {
    flex: 1,
    minWidth: 200,
    gap: 4,
  },
  voiceHeroCard: {
    gap: Spacing.md,
  },
  voiceHeroTop: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.sm,
  },
  voiceOrbMini: {
    width: 44,
    height: 44,
    borderRadius: Radii.pill,
    backgroundColor: Palette.lunarViolet,
    alignItems: 'center',
    justifyContent: 'center',
  },
  voiceHeroCopy: {
    flex: 1,
    gap: 2,
  },
  sectionCard: {
    gap: Spacing.sm,
  },
  suggestionHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: Spacing.xs,
  },
  suggestionTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.xs,
  },
  suggestionHeadline: {
    ...Typography.h3,
    color: Palette.electricBlueBright,
  },
  highlightsRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: Spacing.xs,
  },
  highlightChip: {
    paddingHorizontal: Spacing.sm,
    paddingVertical: 4,
    borderRadius: Radii.pill,
    backgroundColor: Palette.obsidian,
    borderWidth: 1,
    borderColor: Palette.navyBorder,
  },
  highlightText: {
    fontSize: 11,
    color: Palette.textSecondary,
    fontWeight: '600',
  },
  listGap: {
    gap: Spacing.xs,
  },
  taskRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.sm,
    paddingVertical: Spacing.xs + 2,
    paddingHorizontal: Spacing.sm,
    borderRadius: Radii.md,
    backgroundColor: Palette.obsidian,
    borderWidth: 1,
    borderColor: Palette.navyBorderSubtle,
  },
  taskRowOverdue: {
    borderColor: 'rgba(244, 63, 94, 0.4)',
  },
  taskRowBody: {
    flex: 1,
    gap: 2,
  },
  overdueText: {
    color: '#FB7185',
  },
  reasonLabel: {
    fontSize: 11,
    color: Palette.lunarVioletBright,
  },
  rowActions: {
    alignItems: 'flex-end',
    gap: 6,
  },
  miniSnoozeBtn: {
    padding: 4,
    borderRadius: Radii.pill,
    backgroundColor: Palette.navyElevated,
  },
  pressed: {
    opacity: 0.8,
  },
  proactiveItemCard: {
    padding: Spacing.sm,
    borderRadius: Radii.md,
    backgroundColor: Palette.obsidian,
    borderWidth: 1,
    borderColor: Palette.navyBorderSubtle,
    gap: 6,
  },
  timestampMicro: {
    fontSize: 10,
    fontWeight: '600',
    color: Palette.textMuted,
  },
  proactiveActionRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: Spacing.xs,
    paddingTop: 2,
  },
  microBtn: {
    paddingHorizontal: Spacing.sm,
    paddingVertical: 4,
    borderRadius: Radii.pill,
    backgroundColor: Palette.navyElevated,
    borderWidth: 1,
    borderColor: Palette.navyBorder,
  },
  microBtnText: {
    fontSize: 11,
    fontWeight: '600',
    color: Palette.textSecondary,
  },
  ritualQuickRow: {
    gap: Spacing.xs,
  },
  ritualActionsInline: {
    flexDirection: 'row',
    gap: Spacing.xs,
  },
  ritualMiniBtn: {
    flex: 1,
    alignItems: 'center',
    paddingVertical: 7,
    borderRadius: Radii.pill,
    borderWidth: 1,
    borderColor: Palette.navyBorder,
    backgroundColor: Palette.obsidian,
  },
  ritualMiniText: {
    fontSize: 12,
    fontWeight: '600',
    color: Palette.electricBlueBright,
  },
});
