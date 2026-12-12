import {
  cognitiveEngine,
  DEFAULT_NOTIFICATION_PREFERENCES,
  DEFAULT_PROACTIVE_PREFERENCES,
  DEFAULT_VOICE_PREFERENCES,
  LUNA_ENGINES,
  memoryEngine,
  proactiveEngine,
  voiceEngine,
  workflowEngine,
} from '@/engines';
import { computeTaskAnalytics } from '@/engines/task/analytics';
import { prioritizeTasks } from '@/engines/task/prioritization';
import type { TaskItem } from '@/core/types';

jest.mock('expo-audio', () => ({
  createAudioPlayer: jest.fn(),
  setIsAudioActiveAsync: jest.fn(async () => undefined),
  setAudioModeAsync: jest.fn(async () => undefined),
  getRecordingPermissionsAsync: jest.fn(async () => ({ granted: false })),
  requestRecordingPermissionsAsync: jest.fn(async () => ({ granted: false })),
}));

function makeSampleTask(overrides: Partial<TaskItem>): TaskItem {
  const now = '2026-12-05T08:00:00.000Z';
  return {
    id: 'task-sample',
    title: 'Sample task',
    notes: null,
    category: 'work',
    priority: 'medium',
    status: 'pending',
    deadline: null,
    estimatedMinutes: 30,
    recurrenceRule: 'none',
    recurrenceInterval: 1,
    reminderAt: null,
    snoozedUntil: null,
    reminderNotificationId: null,
    subtasks: [],
    createdAt: now,
    updatedAt: now,
    completedAt: null,
    ...overrides,
  };
}

describe('LUNA Modular Engines (Phase 3)', () => {
  it('preserves all 7 independent engine modules with Cognitive Engine active', () => {
    const ids = LUNA_ENGINES.map((engine) => engine.id);
    expect(ids).toEqual([
      'cognitive',
      'memory',
      'proactive',
      'voice',
      'task',
      'workflow',
      'background',
    ]);
    expect(cognitiveEngine.readiness).toBe('active_cloud');
  });

  it('produces data-driven proactive focus and overdue suggestions', () => {
    const now = new Date('2026-12-05T11:00:00.000Z');
    const overdue = makeSampleTask({
      id: 't-overdue',
      title: 'Submit tax filing',
      priority: 'critical',
      deadline: '2026-12-05T09:00:00.000Z',
    });
    const prioritized = prioritizeTasks([overdue], now);
    const analytics = computeTaskAnalytics([overdue], now);

    const suggestion = proactiveEngine.getLatestSuggestion(1, now, prioritized, analytics);
    expect(suggestion.simulated).toBe(false);
    expect(suggestion.category).toBe('alert');
    expect(suggestion.message).toContain('Submit tax filing');

    const empty = proactiveEngine.getLatestSuggestion(0, now, []);
    expect(empty.title).toBe('Runway Clear');
  });

  it('keeps Phase 4/5/6/7 engines active and memory categories structured cleanly', async () => {
    expect(voiceEngine.readiness).toBe('active_cloud');
    expect(proactiveEngine.readiness).toBe('active_cloud');
    expect(memoryEngine.readiness).toBe('active_cloud');
    expect(workflowEngine.readiness).toBe('active_cloud');
    expect(DEFAULT_VOICE_PREFERENCES.speechSpeed).toBe(1.0);
    expect(DEFAULT_PROACTIVE_PREFERENCES.maxDailyInterventions).toBe(8);
    const categories = await memoryEngine.getCategorySummaries();
    expect(categories).toHaveLength(5);
    expect(categories.every((cat) => cat.itemCount === 0)).toBe(true);
    expect(DEFAULT_NOTIFICATION_PREFERENCES.quietHoursStart).toBe('22:00');
  });
});
