export type EngineId =
  | 'cognitive'
  | 'memory'
  | 'proactive'
  | 'voice'
  | 'task'
  | 'workflow'
  | 'background';

export type EngineReadiness =
  | 'active_local'
  | 'active_cloud'
  | 'simulated_phase1'
  | 'not_implemented';

export interface EngineModule {
  readonly id: EngineId;
  readonly name: string;
  readonly readiness: EngineReadiness;
  readonly summary: string;
}

export type TaskPriority = 'low' | 'medium' | 'high' | 'critical';
export type TaskStatus = 'pending' | 'completed';
export type TaskFilter = 'pending' | 'overdue' | 'completed' | 'all';
export type TaskSortMode = 'smart' | 'deadline' | 'priority';

export type TaskCategory =
  | 'general'
  | 'work'
  | 'personal'
  | 'health'
  | 'finance'
  | 'learning';

export type TaskRecurrenceRule = 'none' | 'daily' | 'weekdays' | 'weekly' | 'monthly';

export interface SubtaskItem {
  id: string;
  taskId: string;
  title: string;
  completed: boolean;
  sortOrder: number;
  createdAt: string;
  updatedAt: string;
}

export interface TaskItem {
  id: string;
  title: string;
  notes: string | null;
  category: TaskCategory;
  priority: TaskPriority;
  status: TaskStatus;
  deadline: string | null;
  estimatedMinutes: number | null;
  recurrenceRule: TaskRecurrenceRule;
  recurrenceInterval: number;
  reminderAt: string | null;
  snoozedUntil: string | null;
  reminderNotificationId: string | null;
  subtasks: SubtaskItem[];
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
}

export interface CreateTaskInput {
  title: string;
  notes?: string | null;
  category?: TaskCategory;
  priority: TaskPriority;
  deadline?: string | null;
  estimatedMinutes?: number | null;
  recurrenceRule?: TaskRecurrenceRule;
  recurrenceInterval?: number;
  reminderAt?: string | null;
  subtasks?: string[];
}

export interface UpdateTaskInput {
  title?: string;
  notes?: string | null;
  category?: TaskCategory;
  priority?: TaskPriority;
  deadline?: string | null;
  estimatedMinutes?: number | null;
  recurrenceRule?: TaskRecurrenceRule;
  recurrenceInterval?: number;
  reminderAt?: string | null;
}

export interface TaskProgressSummary {
  total: number;
  completed: number;
  pending: number;
  overdue: number;
  completionRate: number;
}

export interface PrioritizedTask {
  task: TaskItem;
  score: number;
  reason: string;
  isOverdue: boolean;
  isApproaching: boolean;
}

export interface DailyAnalyticsDay {
  dateKey: string;
  label: string;
  completedCount: number;
}

export interface CategoryAnalyticsItem {
  category: TaskCategory;
  pending: number;
  completed: number;
}

export interface TaskAnalyticsSummary {
  daily: {
    completedToday: number;
    pendingTotal: number;
    overdueCount: number;
    dueTodayCount: number;
    completionRate: number;
    plannedMinutesToday: number;
    completedMinutesToday: number;
  };
  weekly: {
    totalCompleted7d: number;
    dailyBreakdown: DailyAnalyticsDay[];
    categoryBreakdown: CategoryAnalyticsItem[];
    streakDays: number;
  };
}

export interface NotificationPreferences {
  remindersEnabled: boolean;
  deadlineAlertsEnabled: boolean;
  deadlineLeadMinutes: number;
  morningBriefingEnabled: boolean;
  morningBriefingTime: string;
  eveningReviewEnabled: boolean;
  eveningReviewTime: string;
  quietHoursEnabled: boolean;
  quietHoursStart: string;
  quietHoursEnd: string;
}

export type ReminderKind =
  | 'task_reminder'
  | 'deadline_approaching'
  | 'morning_briefing'
  | 'evening_review';

export type ReminderStatus = 'scheduled' | 'snoozed' | 'cancelled' | 'completed';

export interface ScheduledReminderRecord {
  id: string;
  taskId: string | null;
  kind: ReminderKind;
  scheduledFor: string;
  notificationId: string | null;
  status: ReminderStatus;
  dedupeKey: string;
  createdAt: string;
  updatedAt: string;
}

export type LunaEventType =
  | 'TASK_CREATED'
  | 'TASK_COMPLETED'
  | 'TASK_UPDATED'
  | 'TASK_OVERDUE'
  | 'DEADLINE_APPROACHING'
  | 'REMINDER_DUE'
  | 'TASK_SNOOZED'
  | 'DAILY_BRIEFING_DUE'
  | 'DAILY_REVIEW_DUE'
  | 'ALL_DAILY_TASKS_COMPLETED'
  | 'MULTIPLE_TASKS_OVERDUE'
  | 'USER_ACTIVE_LATE'
  | 'REMINDER_DISMISSED'
  | 'FOLLOW_UP_DUE'
  | 'PROACTIVE_INTERVENTION_COMPLETED'
  | 'WORKFLOW_CREATED'
  | 'WORKFLOW_APPROVED'
  | 'WORKFLOW_COMPLETED'
  | 'WORKFLOW_FAILED'
  | 'WORKFLOW_MILESTONE_DUE'
  | 'WORKFLOW_SCHEDULE_TRIGGERED'
  | 'WAKE_WORD_ACTIVATED'
  | 'HANDS_FREE_TURN_COMPLETED'
  | 'BACKGROUND_SYNC_TRIGGERED';

export interface LunaDomainEvent<TPayload extends Record<string, unknown> = Record<string, unknown>> {
  id: string;
  type: LunaEventType;
  entityId: string | null;
  dedupeKey: string;
  payload: TPayload;
  createdAt: string;
  processedAt: string | null;
}

export type VoiceInteractionState =
  | 'IDLE'
  | 'LISTENING'
  | 'TRANSCRIBING'
  | 'THINKING'
  | 'SYNTHESIZING'
  | 'SPEAKING'
  | 'INTERRUPTED'
  | 'ERROR';

export type VoiceExpressionStyle = 'natural' | 'encouraging' | 'humorous' | 'serious' | 'calm';

export type VoiceRecognitionLocale = 'en-US' | 'en-IN' | 'ta-IN';

export interface VoicePreferences {
  voiceOutputEnabled: boolean;
  speechSpeed: number;
  speechVolume: number;
  expressionStyle: VoiceExpressionStyle;
  continuousConversation: boolean;
  autoListenAfterReply: boolean;
  offlineFallbackEnabled: boolean;
  recognitionLocale: VoiceRecognitionLocale;
}

export interface VoiceLatencyMetrics {
  speechToTextMs?: number;
  cognitiveMs?: number;
  synthesisTtfaMs?: number;
  playbackStartMs?: number;
  usedOfflineFallback: boolean;
  fallbackReason?: string;
}

export type CognitiveLanguagePreference = 'auto' | 'en' | 'ta' | 'tanglish';

export interface ConversationRecord {
  id: string;
  title: string;
  summary: string | null;
  retentionDays: number;
  createdAt: string;
  updatedAt: string;
}

export interface ConversationTurn {
  id: string;
  conversationId?: string;
  speaker: 'user' | 'luna';
  text: string;
  timestamp: string;
  simulated: boolean;
  model?: string | null;
  toolSummary?: string | null;
  error?: string | null;
}

export interface ProactiveSuggestion {
  id: string;
  title: string;
  message: string;
  category: 'focus' | 'wellness' | 'planning' | 'alert';
  simulated: boolean;
  actionLabel?: string;
  actionRoute?: '/tasks' | '/luna' | '/settings';
  generatedAt: string;
}

export type InterventionPriority = 'LOW' | 'NORMAL' | 'HIGH' | 'CRITICAL';

export type ProactiveDeliveryChannel = 'voice' | 'notification' | 'in_app' | 'none';

export type ProactiveDeliveryStatus =
  | 'delivered'
  | 'suppressed'
  | 'dismissed'
  | 'responded'
  | 'failed';

export type ProactivePersonalityIntensity = 'subtle' | 'balanced' | 'engaged';

export type ProactiveVoiceVsNotification = 'voice_first' | 'balanced' | 'notification_only';

export type ProactiveCategoryKey =
  | 'morning_briefing'
  | 'evening_review'
  | 'deadline_approaching'
  | 'task_overdue'
  | 'multiple_overdue'
  | 'follow_up'
  | 'late_night'
  | 'completion';

export interface ProactivePreferences {
  enabled: boolean;
  spontaneousVoiceEnabled: boolean;
  sleepScheduleEnabled: boolean;
  sleepStart: string;
  sleepEnd: string;
  reminderFrequencyMinutes: number;
  followUpFrequencyMinutes: number;
  maxDailyInterventions: number;
  maxFollowUpsPerTask: number;
  voiceVsNotification: ProactiveVoiceVsNotification;
  personalityIntensity: ProactivePersonalityIntensity;
  languagePreference: CognitiveLanguagePreference;
  pausedUntil: string | null;
  disabledCategories: ProactiveCategoryKey[];
}

export interface ProactiveInterventionRecord {
  id: string;
  eventId: string | null;
  eventType: LunaEventType;
  category: ProactiveCategoryKey;
  taskId: string | null;
  priority: InterventionPriority;
  reason: string;
  message: string;
  channel: ProactiveDeliveryChannel;
  status: ProactiveDeliveryStatus;
  dedupeKey: string;
  userResponse: string | null;
  followUpStatus: 'none' | 'scheduled' | 'completed' | 'cancelled';
  usedAi: boolean;
  expiresAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ProactiveFollowUpRecord {
  id: string;
  taskId: string;
  triggerEventType: LunaEventType;
  category: ProactiveCategoryKey;
  nextRunAt: string;
  attemptCount: number;
  maxAttempts: number;
  status: 'scheduled' | 'completed' | 'cancelled' | 'exhausted';
  lastReason: string;
  dedupeKey: string;
  createdAt: string;
  updatedAt: string;
}

export interface ProactiveContextState {
  now: Date;
  dayOfWeek: string;
  dateKey: string;
  isForeground: boolean;
  isVoiceConversationActive: boolean;
  withinQuietHours: boolean;
  withinSleepSchedule: boolean;
  isLateNightActivity: boolean;
  tasks: TaskItem[];
  prioritizedTasks: PrioritizedTask[];
  analytics: TaskAnalyticsSummary;
  overdueTasks: TaskItem[];
  approachingDeadlineTasks: TaskItem[];
  unfinishedPriorDayTasks: TaskItem[];
  highPriorityUnfinishedTasks: TaskItem[];
  recentInteractionCount: number;
  interventionsTodayCount: number;
  notificationPreferences: NotificationPreferences;
  proactivePreferences: ProactivePreferences;
  voicePreferences: VoicePreferences;
}

export type MemoryCategory =
  | 'EPISODIC'
  | 'SEMANTIC'
  | 'PREFERENCE'
  | 'PROCEDURAL'
  | 'GOAL'
  | 'INSTRUCTION'
  | 'RELATIONSHIP';

export type MemorySourceType =
  | 'explicit'
  | 'conversation'
  | 'voice'
  | 'proactive'
  | 'task_pattern'
  | 'import';

export type MemoryStatus = 'active' | 'archived' | 'superseded' | 'deleted';

export type MemorySyncState = 'synced' | 'pending_upsert' | 'pending_delete';

export interface MemoryItem {
  id: string;
  userId: string;
  category: MemoryCategory;
  title: string;
  content: string;
  summary: string | null;
  tags: string[];
  importance: number;
  confidence: number;
  sourceType: MemorySourceType;
  sourceConversationId: string | null;
  pinned: boolean;
  status: MemoryStatus;
  supersededBy: string | null;
  accessCount: number;
  lastAccessedAt: string | null;
  expiresAt: string | null;
  contentHash: string;
  syncState: MemorySyncState;
  createdAt: string;
  updatedAt: string;
}

export interface ScoredMemoryItem {
  memory: MemoryItem;
  similarity: number;
  relevanceScore: number;
}

export interface MemoryPrivacyPreferences {
  memoryEnabled: boolean;
  autoExtractEnabled: boolean;
  explicitOnlyMode: boolean;
  requireSensitiveConfirmation: boolean;
  cloudSyncEnabled: boolean;
  retentionDays: number | null;
  excludedCategories: MemoryCategory[];
}

export interface AuthSession {
  userId: string;
  email: string | null;
  accessToken: string;
  refreshToken: string | null;
  expiresAtEpochMs: number;
}

export type MemoryCategoryId =
  | 'preferences'
  | 'goals'
  | 'habits'
  | 'important_info'
  | 'conversation_memories';

export interface MemoryCategorySummary {
  id: MemoryCategoryId;
  title: string;
  subtitle: string;
  icon: string;
  futureSource: string;
  itemCount: number;
}

export type WorkflowStatus =
  | 'DRAFT'
  | 'AWAITING_APPROVAL'
  | 'READY'
  | 'RUNNING'
  | 'WAITING'
  | 'PAUSED'
  | 'COMPLETED'
  | 'FAILED'
  | 'CANCELLED';

export type WorkflowActionType =
  | 'CREATE_TASK'
  | 'UPDATE_TASK'
  | 'COMPLETE_TASK'
  | 'CREATE_SUBTASK'
  | 'SCHEDULE_REMINDER'
  | 'CANCEL_REMINDER'
  | 'RESCHEDULE_TASK'
  | 'GET_PENDING_TASKS'
  | 'GET_DAILY_PROGRESS'
  | 'GENERATE_BRIEFING'
  | 'GENERATE_REVIEW'
  | 'RETRIEVE_MEMORY'
  | 'SPEAK_MESSAGE'
  | 'SEND_LOCAL_NOTIFICATION'
  | 'WAIT_UNTIL'
  | 'REQUEST_USER_APPROVAL';

export type WorkflowStepStatus =
  | 'PENDING'
  | 'READY'
  | 'RUNNING'
  | 'WAITING'
  | 'COMPLETED'
  | 'FAILED'
  | 'SKIPPED'
  | 'CANCELLED';

export type WorkflowDomainCategory =
  | 'daily_planning'
  | 'exam_preparation'
  | 'interview_preparation'
  | 'learning_roadmap'
  | 'project_development'
  | 'habit_tracking'
  | 'personal_routine'
  | 'weekly_review'
  | 'career_goal'
  | 'custom';

export type WorkflowScheduleKind =
  | 'once'
  | 'daily'
  | 'weekly'
  | 'custom'
  | 'task_completed'
  | 'deadline_approaching';

export interface WorkflowStepRecord {
  id: string;
  workflowId: string;
  userId: string;
  stepKey: string;
  stepOrder: number;
  actionType: WorkflowActionType;
  title: string;
  description: string;
  inputJson: Record<string, unknown>;
  outputJson: Record<string, unknown> | null;
  status: WorkflowStepStatus;
  conditionIfStepSucceeded: string | null;
  idempotencyKey: string;
  requiresConfirmation: boolean;
  retryCount: number;
  maxRetries: number;
  timeoutMs: number;
  errorMessage: string | null;
  startedAt: string | null;
  completedAt: string | null;
  updatedAt: string;
}

export interface WorkflowDependencyRecord {
  id: string;
  workflowId: string;
  userId: string;
  stepId: string;
  dependsOnStepId: string;
}

export interface WorkflowRecord {
  id: string;
  userId: string;
  title: string;
  objective: string;
  category: WorkflowDomainCategory;
  priority: TaskPriority;
  status: WorkflowStatus;
  planVersionHash: string;
  approvedVersionHash: string | null;
  requiresApproval: boolean;
  approvalReasons: string[];
  previewSummary: string;
  deadline: string | null;
  progressPercent: number;
  currentStepId: string | null;
  failureReason: string | null;
  steps: WorkflowStepRecord[];
  dependencies: WorkflowDependencyRecord[];
  createdAt: string;
  updatedAt: string;
  startedAt: string | null;
  completedAt: string | null;
}

export interface WorkflowExecutionHistoryRecord {
  id: string;
  workflowId: string;
  stepId: string | null;
  userId: string;
  attempt: number;
  status: string;
  idempotencyKey: string;
  detail: Record<string, unknown>;
  durationMs: number;
  createdAt: string;
}

export interface WorkflowApprovalRecord {
  id: string;
  workflowId: string;
  userId: string;
  planVersionHash: string;
  decision: 'pending' | 'approved' | 'rejected' | 'invalidated';
  previewSummary: string;
  reasons: string[];
  decidedAt: string | null;
  createdAt: string;
}

export interface WorkflowTemplateStepSpec {
  stepKey: string;
  title: string;
  description: string;
  actionType: WorkflowActionType;
  inputs: Record<string, unknown>;
  dependsOn: string[];
}

export interface WorkflowTemplateRecord {
  id: string;
  userId: string;
  slug: string;
  title: string;
  description: string;
  category: WorkflowDomainCategory;
  isBuiltin: boolean;
  steps: WorkflowTemplateStepSpec[];
  createdAt: string;
  updatedAt: string;
}

export interface WorkflowScheduleRecord {
  id: string;
  workflowId: string;
  templateId: string | null;
  userId: string;
  scheduleKind: WorkflowScheduleKind;
  cronOrTime: string;
  nextRunAt: string | null;
  lastRunAt: string | null;
  triggerTaskId: string | null;
  triggerLeadMinutes: number;
  notificationId: string | null;
  enabled: boolean;
  missedPolicy: 'skip' | 'run_once_recover';
  lastDispatchedKey: string | null;
  createdAt: string;
  updatedAt: string;
}

export type HandsFreeBackgroundState =
  | 'DISABLED'
  | 'STANDBY'
  | 'WAKE_WORD_DETECTED'
  | 'LISTENING'
  | 'THINKING'
  | 'SPEAKING'
  | 'INTERRUPTED'
  | 'ERROR'
  | 'PAUSED';

export interface BackgroundPreferences {
  heyLunaEnabled: boolean;
  backgroundListeningEnabled: boolean;
  proactiveSpokenRemindersEnabled: boolean;
  scheduledWorkflowsEnabled: boolean;
  wakeWordSensitivity: number;
  conversationTimeoutSeconds: number;
}
