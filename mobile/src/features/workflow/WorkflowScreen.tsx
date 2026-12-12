import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { router } from 'expo-router';

import type {
  WorkflowExecutionHistoryRecord,
  WorkflowRecord,
  WorkflowScheduleRecord,
  WorkflowTemplateRecord,
} from '@/core/types';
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
import { voiceEngine } from '@/engines/voice/voiceEngine';
import { workflowEngine } from '@/engines/workflow/workflowEngine';
import { voiceNativeBridge } from '@/native/android/voiceNative';

type WorkflowTabFilter = 'active' | 'approvals' | 'completed' | 'templates' | 'schedules';

function statusBadgeTone(
  status: WorkflowRecord['status'],
): 'success' | 'violet' | 'blue' | 'danger' | 'neutral' {
  switch (status) {
    case 'COMPLETED':
      return 'success';
    case 'RUNNING':
    case 'READY':
      return 'blue';
    case 'AWAITING_APPROVAL':
    case 'WAITING':
    case 'PAUSED':
      return 'violet';
    case 'FAILED':
      return 'danger';
    default:
      return 'neutral';
  }
}

export function WorkflowScreen() {
  const [workflows, setWorkflows] = useState<WorkflowRecord[]>([]);
  const [templates, setTemplates] = useState<WorkflowTemplateRecord[]>([]);
  const [schedules, setSchedules] = useState<WorkflowScheduleRecord[]>([]);
  const [activeTab, setActiveTab] = useState<WorkflowTabFilter>('active');
  const [objectiveInput, setObjectiveInput] = useState('');
  const [planning, setPlanning] = useState(false);
  const [listeningVoice, setListeningVoice] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [expandedHistoryId, setExpandedHistoryId] = useState<string | null>(null);
  const [historyByWf, setHistoryByWf] = useState<Record<string, WorkflowExecutionHistoryRecord[]>>(
    {},
  );

  // Custom template builder
  const [showTplForm, setShowTplForm] = useState(false);
  const [tplTitle, setTplTitle] = useState('');
  const [tplTaskTitle, setTplTaskTitle] = useState('');

  const refreshAll = useCallback(async () => {
    try {
      const [wfs, tpls, scheds] = await Promise.all([
        workflowEngine.listWorkflows(),
        workflowEngine.listTemplates(),
        workflowEngine.listSchedules(),
      ]);
      setWorkflows(wfs);
      setTemplates(tpls);
      setSchedules(scheds);
    } catch {
      // preserve prior state cleanly
    }
  }, []);

  useEffect(() => {
    let active = true;
    void Promise.all([
      workflowEngine.listWorkflows(),
      workflowEngine.listTemplates(),
      workflowEngine.listSchedules(),
    ])
      .then(([wfs, tpls, scheds]) => {
        if (!active) return;
        setWorkflows(wfs);
        setTemplates(tpls);
        setSchedules(scheds);
      })
      .catch(() => undefined);

    const unsub = workflowEngine.subscribe(() => {
      void refreshAll();
    });
    return () => {
      active = false;
      unsub();
    };
  }, [refreshAll]);

  const handlePlanWorkflow = async (objectiveText?: string) => {
    const goal = (objectiveText ?? objectiveInput).trim();
    if (goal.length < 3) {
      setErrorMessage('Describe a workflow objective (at least 3 characters).');
      return;
    }
    setPlanning(true);
    setErrorMessage(null);
    setStatusMessage(null);
    try {
      const planned = await workflowEngine.createWorkflow({ objective: goal });
      setObjectiveInput('');
      if (planned.workflow.requiresApproval) {
        setActiveTab('approvals');
        setStatusMessage(
          `Planned "${planned.workflow.title}" (${planned.planningLatencyMs}ms). Review & approve before running.`,
        );
      } else {
        setActiveTab('active');
        setStatusMessage(`Planned "${planned.workflow.title}" (${planned.planningLatencyMs}ms).`);
      }
      await refreshAll();
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Unable to create workflow.');
    } finally {
      setPlanning(false);
    }
  };

  const handleVoicePlan = async () => {
    if (listeningVoice) {
      void voiceNativeBridge.stopListening().catch(() => undefined);
      setListeningVoice(false);
      return;
    }
    setListeningVoice(true);
    setErrorMessage(null);
    try {
      const granted = await voiceNativeBridge.ensureMicrophonePermission();
      if (!granted || !voiceNativeBridge.isSpeechRecognitionAvailable()) {
        setErrorMessage('Speech recognition is unavailable on this device/emulator.');
        setListeningVoice(false);
        return;
      }

      const transcript = await new Promise<string>((resolve, reject) => {
        const resSub = voiceNativeBridge.addListener('onSpeechFinalResult', (evt) => {
          resSub?.remove();
          errSub?.remove();
          resolve(evt.text ?? '');
        });
        const errSub = voiceNativeBridge.addListener('onSpeechError', (evt) => {
          resSub?.remove();
          errSub?.remove();
          reject(new Error(evt.message || 'Speech recognition failed.'));
        });
        void voiceNativeBridge.startListening('en-IN').then((started) => {
          if (!started) {
            resSub?.remove();
            errSub?.remove();
            reject(new Error('Could not start native microphone capture.'));
          }
        });
      });

      const spoken = transcript.trim();
      if (!spoken) {
        setErrorMessage('Did not catch a voice command. Try typing or speaking clearly.');
        return;
      }
      setObjectiveInput(spoken);
      await handlePlanWorkflow(spoken);
      void voiceEngine
        .speakText(`Workflow plan created for ${spoken.slice(0, 60)}.`)
        .catch(() => undefined);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Voice recognition unavailable.');
    } finally {
      setListeningVoice(false);
    }
  };

  const handleToggleHistory = async (workflowId: string) => {
    if (expandedHistoryId === workflowId) {
      setExpandedHistoryId(null);
      return;
    }
    const items = await workflowEngine.getExecutionHistory(workflowId);
    setHistoryByWf((prev) => ({ ...prev, [workflowId]: items }));
    setExpandedHistoryId(workflowId);
  };

  const handleSaveTemplate = async () => {
    if (!tplTitle.trim() || !tplTaskTitle.trim()) {
      setErrorMessage('Enter template title and initial task step title.');
      return;
    }
    await workflowEngine.saveCustomTemplate({
      title: tplTitle.trim(),
      description: `Custom template creating "${tplTaskTitle.trim()}"`,
      category: 'custom',
      steps: [
        {
          stepKey: 'c1',
          title: tplTaskTitle.trim(),
          description: 'Custom workflow task step',
          actionType: 'CREATE_TASK',
          inputs: { title: tplTaskTitle.trim(), category: 'general', priority: 'medium' },
          dependsOn: [],
        },
      ],
    });
    setTplTitle('');
    setTplTaskTitle('');
    setShowTplForm(false);
    setStatusMessage('Custom workflow template saved.');
    await refreshAll();
  };

  const pendingApprovals = useMemo(
    () => workflows.filter((w) => w.status === 'AWAITING_APPROVAL'),
    [workflows],
  );
  const activeWorkflows = useMemo(
    () =>
      workflows.filter((w) =>
        ['DRAFT', 'READY', 'RUNNING', 'WAITING', 'PAUSED', 'FAILED'].includes(w.status),
      ),
    [workflows],
  );
  const completedWorkflows = useMemo(
    () => workflows.filter((w) => w.status === 'COMPLETED' || w.status === 'CANCELLED'),
    [workflows],
  );

  const displayedWorkflows =
    activeTab === 'approvals'
      ? pendingApprovals
      : activeTab === 'completed'
        ? completedWorkflows
        : activeWorkflows;

  return (
    <ScreenContainer>
      <View style={styles.headerRow}>
        <View style={styles.headerLeft}>
          <Pressable
            onPress={() => (router.canGoBack() ? router.back() : router.push('/'))}
            style={styles.backButton}
            testID="workflow-back-button">
            <Ionicons name="chevron-back" size={20} color={Palette.textPrimary} />
          </Pressable>
          <View style={styles.titleBlock}>
            <Text style={Typography.caption}>WORKFLOW ENGINE</Text>
            <Text style={Typography.h1}>Workflow Hub</Text>
          </View>
        </View>
        <StatusBadge
          label={`${workflows.length} Total`}
          tone={pendingApprovals.length > 0 ? 'violet' : 'blue'}
        />
      </View>

      {/* Natural-Language & Voice Goal Planner */}
      <SurfaceCard variant="accentViolet" style={styles.card}>
        <Text style={Typography.h3}>Plan Goal Workflow</Text>
        <Text style={Typography.bodySmall}>
          Turn objectives (study schedules, roadmaps, coding drills, weekly reviews) into verified
          multi-step execution plans.
        </Text>
        <TextInput
          value={objectiveInput}
          onChangeText={setObjectiveInput}
          placeholder="e.g., Prepare my study schedule for tomorrow's exam"
          placeholderTextColor={Palette.textMuted}
          multiline
          style={styles.input}
          testID="workflow-objective-input"
        />
        <View style={styles.rowGap}>
          <GlowButton
            label={planning ? 'Planning...' : 'Plan Workflow'}
            onPress={() => void handlePlanWorkflow()}
            disabled={planning}
            style={styles.flexOne}
            testID="workflow-create-button"
          />
          <Pressable
            onPress={() => void handleVoicePlan()}
            style={[styles.voiceBtn, listeningVoice && styles.voiceBtnActive]}
            testID="workflow-voice-button">
            <Ionicons
              name={listeningVoice ? 'radio' : 'mic-outline'}
              size={20}
              color={Palette.textPrimary}
            />
          </Pressable>
        </View>
        {statusMessage ? <Text style={styles.statusText}>{statusMessage}</Text> : null}
        {errorMessage ? <Text style={styles.errorText}>{errorMessage}</Text> : null}
      </SurfaceCard>

      {/* Pending Approvals Callout */}
      {pendingApprovals.length > 0 && activeTab !== 'approvals' ? (
        <SurfaceCard variant="accentBlue" style={styles.card}>
          <View style={styles.rowBetween}>
            <Text style={Typography.h3}>
              {pendingApprovals.length} Workflow{pendingApprovals.length === 1 ? '' : 's'} Awaiting
              Approval
            </Text>
            <Pressable onPress={() => setActiveTab('approvals')} style={styles.smallBtn}>
              <Text style={styles.smallBtnText}>Review</Text>
            </Pressable>
          </View>
          <Text style={Typography.bodySmall}>
            Explicit confirmation is required before bulk creation, rescheduling, or routine changes.
          </Text>
        </SurfaceCard>
      ) : null}

      {/* Section Filter Chips */}
      <View style={styles.tabRow}>
        {(
          [
            { id: 'active', label: `Active (${activeWorkflows.length})` },
            { id: 'approvals', label: `Approvals (${pendingApprovals.length})` },
            { id: 'completed', label: `Done (${completedWorkflows.length})` },
            { id: 'templates', label: `Templates (${templates.length})` },
            { id: 'schedules', label: `Schedules (${schedules.length})` },
          ] as { id: WorkflowTabFilter; label: string }[]
        ).map((tab) => (
          <Pressable
            key={tab.id}
            onPress={() => setActiveTab(tab.id)}
            style={[styles.chip, activeTab === tab.id && styles.chipSelected]}
            testID={`workflow-tab-${tab.id}`}>
            <Text style={[styles.chipText, activeTab === tab.id && styles.chipTextSelected]}>
              {tab.label}
            </Text>
          </Pressable>
        ))}
      </View>

      {/* Templates Tab */}
      {activeTab === 'templates' ? (
        <View style={styles.listGap}>
          <GlowButton
            label={showTplForm ? 'Cancel Custom Template' : '+ Save Custom Template'}
            variant="secondary"
            onPress={() => setShowTplForm((v) => !v)}
          />
          {showTplForm ? (
            <SurfaceCard style={styles.card}>
              <TextInput
                value={tplTitle}
                onChangeText={setTplTitle}
                placeholder="Template name (e.g., Sunday Reset)"
                placeholderTextColor={Palette.textMuted}
                style={styles.input}
              />
              <TextInput
                value={tplTaskTitle}
                onChangeText={setTplTaskTitle}
                placeholder="Primary task title (e.g., Plan weekly calendar)"
                placeholderTextColor={Palette.textMuted}
                style={styles.input}
              />
              <GlowButton label="Save Template" onPress={() => void handleSaveTemplate()} />
            </SurfaceCard>
          ) : null}
          {templates.map((tpl) => (
            <SurfaceCard key={tpl.id} style={styles.card}>
              <View style={styles.rowBetween}>
                <Text style={Typography.h3}>{tpl.title}</Text>
                <StatusBadge
                  label={tpl.isBuiltin ? 'Built-in' : 'Custom'}
                  tone={tpl.isBuiltin ? 'blue' : 'violet'}
                />
              </View>
              <Text style={Typography.bodySmall}>{tpl.description}</Text>
              <Text style={Typography.caption}>
                {tpl.steps.length} step(s) · {tpl.category.replace(/_/g, ' ')}
              </Text>
              <View style={styles.rowGap}>
                <GlowButton
                  label="Create Workflow"
                  onPress={() => {
                    void workflowEngine.createWorkflowFromTemplate(tpl.id).then((wf) => {
                      setActiveTab(wf.requiresApproval ? 'approvals' : 'active');
                      void refreshAll();
                    });
                  }}
                  style={styles.flexOne}
                />
                {!tpl.isBuiltin ? (
                  <Pressable
                    onPress={() => void workflowEngine.deleteCustomTemplate(tpl.id).then(refreshAll)}
                    style={styles.smallBtn}>
                    <Text style={styles.smallBtnText}>Delete</Text>
                  </Pressable>
                ) : null}
              </View>
            </SurfaceCard>
          ))}
        </View>
      ) : activeTab === 'schedules' ? (
        <View style={styles.listGap}>
          {schedules.length === 0 ? (
            <EmptyStateCard
              icon={<Ionicons name="calendar-outline" size={22} color={Palette.electricBlueBright} />}
              badgeLabel="No Active Schedules"
              title="No workflow schedules configured"
              description="Schedule any workflow daily, weekly, or on task completion triggers from its card."
            />
          ) : (
            schedules.map((sched) => (
              <SurfaceCard key={sched.id} style={styles.card}>
                <View style={styles.rowBetween}>
                  <Text style={Typography.h3}>Schedule ({sched.scheduleKind})</Text>
                  <StatusBadge label={sched.enabled ? 'Enabled' : 'Done'} tone="blue" />
                </View>
                <Text style={Typography.bodySmall}>
                  Trigger: {sched.cronOrTime} · Next run: {sched.nextRunAt ?? 'Event-driven'}
                </Text>
                <Text style={Typography.caption}>
                  Missed policy: {sched.missedPolicy} · Last run: {sched.lastRunAt ?? 'Never'}
                </Text>
              </SurfaceCard>
            ))
          )}
        </View>
      ) : displayedWorkflows.length === 0 ? (
        <EmptyStateCard
          icon={<Ionicons name="git-branch-outline" size={24} color={Palette.lunarVioletBright} />}
          badgeLabel={activeTab.toUpperCase()}
          title="No workflows in this view"
          description="Plan a goal workflow above or pick a reusable routine from the Templates tab."
        />
      ) : (
        <View style={styles.listGap}>
          {displayedWorkflows.map((wf) => {
            const completedSteps = wf.steps.filter(
              (s) => s.status === 'COMPLETED' || s.status === 'SKIPPED',
            ).length;
            const auditRows = historyByWf[wf.id] ?? [];
            return (
              <SurfaceCard
                key={wf.id}
                variant={wf.status === 'AWAITING_APPROVAL' ? 'accentBlue' : 'default'}
                style={styles.card}>
                <View style={styles.rowBetween}>
                  <View style={styles.flexOne}>
                    <Text style={Typography.h3}>{wf.title}</Text>
                    <Text style={Typography.caption}>
                      {wf.category.replace(/_/g, ' ')} · Priority: {wf.priority}
                    </Text>
                  </View>
                  <StatusBadge label={wf.status} tone={statusBadgeTone(wf.status)} />
                </View>

                <Text style={Typography.bodySmall}>{wf.objective}</Text>

                <ProgressBar
                  completed={completedSteps}
                  total={wf.steps.length}
                  label={`Execution Progress · ${wf.progressPercent}% (${completedSteps}/${wf.steps.length} steps)`}
                />

                {wf.status === 'AWAITING_APPROVAL' ? (
                  <View style={styles.approvalBox}>
                    <Text style={Typography.caption}>APPROVAL PREVIEW</Text>
                    <Text style={Typography.bodySmall}>{wf.previewSummary}</Text>
                    {wf.approvalReasons.map((reason) => (
                      <Text key={reason} style={styles.reasonText}>
                        • {reason}
                      </Text>
                    ))}
                    <View style={styles.rowGap}>
                      <GlowButton
                        label="Approve & Unlock"
                        onPress={() => {
                          void workflowEngine.approveWorkflow(wf.id, 'approve').then((res) => {
                            if (res) {
                              setActiveTab('active');
                            }
                            void refreshAll();
                          });
                        }}
                        style={styles.flexOne}
                        testID={`workflow-approve-${wf.id}`}
                      />
                      <Pressable
                        onPress={() =>
                          void workflowEngine.approveWorkflow(wf.id, 'reject').then(refreshAll)
                        }
                        style={styles.smallBtn}>
                        <Text style={styles.smallBtnText}>Reject</Text>
                      </Pressable>
                    </View>
                  </View>
                ) : null}

                {/* Step Timeline */}
                <View style={styles.timeline}>
                  {wf.steps.map((step) => (
                    <View key={step.id} style={styles.stepRow}>
                      <View style={styles.stepCopy}>
                        <Text style={styles.stepTitle}>
                          {step.stepOrder + 1}. {step.title}
                        </Text>
                        <Text style={Typography.caption}>
                          {step.actionType} · {step.status}
                          {step.retryCount > 0 ? ` · Retries: ${step.retryCount}` : ''}
                        </Text>
                        {step.errorMessage ? (
                          <Text style={styles.errorText}>{step.errorMessage}</Text>
                        ) : null}
                      </View>
                      {step.status === 'FAILED' ? (
                        <Pressable
                          onPress={() => void workflowEngine.retryStep(wf.id, step.id).then(refreshAll)}
                          style={styles.smallBtn}>
                          <Text style={styles.smallBtnText}>Retry</Text>
                        </Pressable>
                      ) : null}
                    </View>
                  ))}
                </View>

                {/* Action Controls */}
                <View style={styles.chipGrid}>
                  {wf.status === 'READY' || wf.status === 'PAUSED' ? (
                    <Pressable
                      onPress={() => void workflowEngine.startWorkflow(wf.id).then(refreshAll)}
                      style={[styles.chip, styles.chipSelected]}
                      testID={`workflow-start-${wf.id}`}>
                      <Text style={styles.chipTextSelected}>
                        {wf.status === 'PAUSED' ? 'Resume' : 'Start Execution'}
                      </Text>
                    </Pressable>
                  ) : null}
                  {wf.status === 'RUNNING' ? (
                    <Pressable
                      onPress={() => void workflowEngine.pauseWorkflow(wf.id).then(refreshAll)}
                      style={styles.chip}>
                      <Text style={styles.chipText}>Pause</Text>
                    </Pressable>
                  ) : null}
                  {wf.status !== 'COMPLETED' && wf.status !== 'CANCELLED' ? (
                    <Pressable
                      onPress={() => void workflowEngine.cancelWorkflow(wf.id).then(refreshAll)}
                      style={styles.chip}>
                      <Text style={styles.chipText}>Cancel</Text>
                    </Pressable>
                  ) : null}
                  <Pressable
                    onPress={() =>
                      void workflowEngine
                        .scheduleWorkflow({
                          workflowId: wf.id,
                          scheduleKind: 'daily',
                          cronOrTime: '08:30',
                        })
                        .then(() => {
                          setStatusMessage(`Daily 08:30 schedule added for "${wf.title}".`);
                          void refreshAll();
                        })
                    }
                    style={styles.chip}>
                    <Text style={styles.chipText}>+ Schedule Daily</Text>
                  </Pressable>
                  <Pressable
                    onPress={() => void handleToggleHistory(wf.id)}
                    style={styles.chip}>
                    <Text style={styles.chipText}>
                      {expandedHistoryId === wf.id ? 'Hide Logs' : 'Audit Log'}
                    </Text>
                  </Pressable>
                </View>

                {expandedHistoryId === wf.id ? (
                  <View style={styles.historyBox}>
                    <Text style={Typography.caption}>EXECUTION AUDIT LOG</Text>
                    {auditRows.length === 0 ? (
                      <Text style={Typography.caption}>No execution attempts recorded yet.</Text>
                    ) : (
                      auditRows.slice(0, 6).map((h) => (
                        <Text key={h.id} style={Typography.caption}>
                          [{h.status}] attempt {h.attempt} · {h.durationMs}ms
                        </Text>
                      ))
                    )}
                  </View>
                ) : null}
              </SurfaceCard>
            );
          })}
        </View>
      )}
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
  headerLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.sm,
  },
  backButton: {
    width: 36,
    height: 36,
    borderRadius: Radii.md,
    backgroundColor: Palette.navySurface,
    borderWidth: 1,
    borderColor: Palette.navyBorder,
    alignItems: 'center',
    justifyContent: 'center',
  },
  titleBlock: {
    gap: 2,
  },
  card: {
    gap: Spacing.sm,
  },
  rowBetween: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: Spacing.sm,
  },
  rowGap: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.xs,
  },
  flexOne: {
    flex: 1,
  },
  input: {
    paddingHorizontal: Spacing.sm,
    paddingVertical: 10,
    borderRadius: Radii.md,
    backgroundColor: Palette.obsidian,
    borderWidth: 1,
    borderColor: Palette.navyBorder,
    color: Palette.textPrimary,
    fontSize: 14,
  },
  voiceBtn: {
    width: 46,
    height: 46,
    borderRadius: Radii.md,
    backgroundColor: Palette.obsidian,
    borderWidth: 1,
    borderColor: Palette.lunarViolet,
    alignItems: 'center',
    justifyContent: 'center',
  },
  voiceBtnActive: {
    backgroundColor: Palette.lunarVioletSoft,
  },
  tabRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: Spacing.xs,
  },
  chipGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: Spacing.xs,
  },
  chip: {
    paddingHorizontal: Spacing.sm,
    paddingVertical: 6,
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
    fontSize: 12,
    fontWeight: '600',
    color: Palette.textSecondary,
  },
  chipTextSelected: {
    fontSize: 12,
    fontWeight: '600',
    color: Palette.textPrimary,
  },
  listGap: {
    gap: Spacing.sm,
  },
  approvalBox: {
    gap: 6,
    padding: Spacing.sm,
    borderRadius: Radii.md,
    backgroundColor: Palette.obsidian,
    borderWidth: 1,
    borderColor: Palette.electricBlue,
  },
  reasonText: {
    fontSize: 12,
    color: Palette.electricBlueBright,
  },
  timeline: {
    gap: Spacing.xs,
    borderTopWidth: 1,
    borderTopColor: Palette.navyBorderSubtle,
    paddingTop: Spacing.xs,
  },
  stepRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: Spacing.xs,
  },
  stepCopy: {
    flex: 1,
    gap: 2,
  },
  stepTitle: {
    fontSize: 13,
    fontWeight: '600',
    color: Palette.textPrimary,
  },
  smallBtn: {
    paddingHorizontal: Spacing.sm,
    paddingVertical: 6,
    borderRadius: Radii.md,
    backgroundColor: Palette.obsidian,
    borderWidth: 1,
    borderColor: Palette.navyBorder,
  },
  smallBtnText: {
    fontSize: 12,
    fontWeight: '600',
    color: Palette.textPrimary,
  },
  historyBox: {
    gap: 4,
    paddingTop: Spacing.xs,
    borderTopWidth: 1,
    borderTopColor: Palette.navyBorderSubtle,
  },
  statusText: {
    fontSize: 12,
    color: Palette.electricBlueBright,
  },
  errorText: {
    fontSize: 12,
    color: '#FB7185',
  },
});
