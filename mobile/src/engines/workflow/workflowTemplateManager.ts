import type {
  WorkflowDomainCategory,
  WorkflowTemplateRecord,
  WorkflowTemplateStepSpec,
} from '@/core/types';
import type { WorkflowRepository } from './workflowRepository';

interface BuiltinTemplateSeed {
  slug: string;
  title: string;
  description: string;
  category: WorkflowDomainCategory;
  steps: WorkflowTemplateStepSpec[];
}

export const BUILTIN_WORKFLOW_TEMPLATES: readonly BuiltinTemplateSeed[] = [
  {
    slug: 'morning_routine',
    title: 'Morning Routine',
    description: 'Check today’s progress, deliver morning briefing, and review priority queue.',
    category: 'personal_routine',
    steps: [
      {
        stepKey: 'm1',
        title: 'Check daily progress',
        description: 'Inspect pending and overdue counts.',
        actionType: 'GET_DAILY_PROGRESS',
        inputs: {},
        dependsOn: [],
      },
      {
        stepKey: 'm2',
        title: 'Fetch pending focus tasks',
        description: 'Load top ranked tasks for the day.',
        actionType: 'GET_PENDING_TASKS',
        inputs: {},
        dependsOn: [],
      },
      {
        stepKey: 'm3',
        title: 'Generate morning briefing',
        description: 'Compose structured morning focus plan.',
        actionType: 'GENERATE_BRIEFING',
        inputs: {},
        dependsOn: ['m1', 'm2'],
      },
      {
        stepKey: 'm4',
        title: 'Speak morning briefing',
        description: 'Read summary when voice output is enabled.',
        actionType: 'SPEAK_MESSAGE',
        inputs: { message: 'Good morning. Your focus queue and progress check are ready.' },
        dependsOn: ['m3'],
      },
    ],
  },
  {
    slug: 'evening_review',
    title: 'Evening Review',
    description: 'Summarize today’s wins and prep tomorrow’s open focus.',
    category: 'personal_routine',
    steps: [
      {
        stepKey: 'e1',
        title: 'Inspect today’s completion analytics',
        description: 'Gather completed tasks and focus minutes.',
        actionType: 'GET_DAILY_PROGRESS',
        inputs: {},
        dependsOn: [],
      },
      {
        stepKey: 'e2',
        title: 'Generate evening reflection',
        description: 'Compile an honest summary of today.',
        actionType: 'GENERATE_REVIEW',
        inputs: {},
        dependsOn: ['e1'],
      },
      {
        stepKey: 'e3',
        title: 'Send evening check-in notification',
        description: 'Notify user softly before quiet hours.',
        actionType: 'SEND_LOCAL_NOTIFICATION',
        inputs: { title: 'Evening Review Ready', message: 'Check your daily wins in L.U.N.A.' },
        dependsOn: ['e2'],
      },
    ],
  },
  {
    slug: 'exam_preparation',
    title: 'Exam Preparation',
    description: 'Retrieve study habits, schedule focused concept & practice blocks, and set reminder.',
    category: 'exam_preparation',
    steps: [
      {
        stepKey: 'ex1',
        title: 'Recall study preferences',
        description: 'Check stored learning habits.',
        actionType: 'RETRIEVE_MEMORY',
        inputs: { query: 'study preference exam schedule', limit: 4 },
        dependsOn: [],
      },
      {
        stepKey: 'ex2',
        title: 'Create core concept revision block',
        description: 'Dedicated high-priority revision session.',
        actionType: 'CREATE_TASK',
        inputs: {
          title: 'Core concept revision & summary notes',
          category: 'learning',
          priority: 'high',
          estimated_minutes: 60,
        },
        dependsOn: ['ex1'],
      },
      {
        stepKey: 'ex3',
        title: 'Create timed practice quiz block',
        description: 'Solve past problems under time limit.',
        actionType: 'CREATE_TASK',
        inputs: {
          title: 'Timed practice paper & error review',
          category: 'learning',
          priority: 'high',
          estimated_minutes: 45,
        },
        dependsOn: ['ex1'],
      },
    ],
  },
  {
    slug: 'interview_preparation',
    title: 'Interview Preparation',
    description: 'Coordinate DSA coding drills, system design study, and mock review.',
    category: 'interview_preparation',
    steps: [
      {
        stepKey: 'in1',
        title: 'Retrieve target role goals',
        description: 'Check interview focus memories.',
        actionType: 'RETRIEVE_MEMORY',
        inputs: { query: 'interview target role skills', limit: 4 },
        dependsOn: [],
      },
      {
        stepKey: 'in2',
        title: 'Schedule DSA timed drill',
        description: 'Practice two medium problems.',
        actionType: 'CREATE_TASK',
        inputs: {
          title: 'Solve 2 timed DSA interview problems',
          category: 'learning',
          priority: 'high',
          estimated_minutes: 60,
        },
        dependsOn: ['in1'],
      },
      {
        stepKey: 'in3',
        title: 'Schedule system design walkthrough',
        description: 'Review scalability trade-offs.',
        actionType: 'CREATE_TASK',
        inputs: {
          title: 'System design case study walkthrough',
          category: 'learning',
          priority: 'medium',
          estimated_minutes: 45,
        },
        dependsOn: ['in1'],
      },
    ],
  },
  {
    slug: 'daily_coding_practice',
    title: 'Daily Coding Practice',
    description: 'Keep coding consistency sharp with one daily algorithmic session.',
    category: 'habit_tracking',
    steps: [
      {
        stepKey: 'cp1',
        title: 'Create coding drill task',
        description: 'Daily 45-minute problem-solving block.',
        actionType: 'CREATE_TASK',
        inputs: {
          title: 'Daily coding practice session (45m)',
          category: 'learning',
          priority: 'medium',
          estimated_minutes: 45,
        },
        dependsOn: [],
      },
      {
        stepKey: 'cp2',
        title: 'Break down warm-up step',
        description: 'Add structured subtask.',
        actionType: 'CREATE_SUBTASK',
        inputs: { from_step_key: 'cp1', title: '15m warm-up + 30m core problem' },
        dependsOn: ['cp1'],
      },
    ],
  },
  {
    slug: 'weekly_productivity_review',
    title: 'Weekly Productivity Review',
    description: 'Analyze 7-day completion rate, spot overdue bottlenecks, and summarize.',
    category: 'weekly_review',
    steps: [
      {
        stepKey: 'wr1',
        title: 'Fetch 7-day analytics',
        description: 'Inspect weekly streak and completions.',
        actionType: 'GET_DAILY_PROGRESS',
        inputs: {},
        dependsOn: [],
      },
      {
        stepKey: 'wr2',
        title: 'List remaining backlog',
        description: 'Inspect uncompleted tasks.',
        actionType: 'GET_PENDING_TASKS',
        inputs: {},
        dependsOn: [],
      },
      {
        stepKey: 'wr3',
        title: 'Generate weekly review summary',
        description: 'Produce factual review.',
        actionType: 'GENERATE_REVIEW',
        inputs: {},
        dependsOn: ['wr1', 'wr2'],
      },
    ],
  },
  {
    slug: 'project_development',
    title: 'Project Development Sprint',
    description: 'Create architecture, implementation, and verification tasks with dependencies.',
    category: 'project_development',
    steps: [
      {
        stepKey: 'pd1',
        title: 'Define sprint specification task',
        description: 'Scope boundaries and edge cases.',
        actionType: 'CREATE_TASK',
        inputs: {
          title: 'Finalize sprint technical specification',
          category: 'work',
          priority: 'high',
          estimated_minutes: 45,
        },
        dependsOn: [],
      },
      {
        stepKey: 'pd2',
        title: 'Create core implementation task',
        description: 'Build feature modules and tests.',
        actionType: 'CREATE_TASK',
        inputs: {
          title: 'Implement core module and automated tests',
          category: 'work',
          priority: 'high',
          estimated_minutes: 90,
        },
        dependsOn: ['pd1'],
      },
    ],
  },
  {
    slug: 'skill_development',
    title: 'Skill Development Track',
    description: 'Recall personal goals, schedule deep learning block, and add practice milestone.',
    category: 'learning_roadmap',
    steps: [
      {
        stepKey: 'sd1',
        title: 'Retrieve skill goals',
        description: 'Fetch saved learning context.',
        actionType: 'RETRIEVE_MEMORY',
        inputs: { query: 'skill goal learning roadmap', limit: 4 },
        dependsOn: [],
      },
      {
        stepKey: 'sd2',
        title: 'Create deep study session',
        description: 'Structured concept study.',
        actionType: 'CREATE_TASK',
        inputs: {
          title: 'Focused skill study & hands-on notes',
          category: 'learning',
          priority: 'medium',
          estimated_minutes: 50,
        },
        dependsOn: ['sd1'],
      },
    ],
  },
];

export class WorkflowTemplateManager {
  private readonly cache = new Map<string, WorkflowTemplateRecord[]>();

  constructor(private readonly repo: WorkflowRepository) {}

  async listTemplates(userId: string): Promise<WorkflowTemplateRecord[]> {
    const hit = this.cache.get(userId);
    if (hit && hit.length >= BUILTIN_WORKFLOW_TEMPLATES.length) {
      return hit;
    }

    let existing = await this.repo.listTemplates(userId);
    const existingSlugs = new Set(existing.map((t) => t.slug));
    const now = new Date().toISOString();

    for (const seed of BUILTIN_WORKFLOW_TEMPLATES) {
      if (!existingSlugs.has(seed.slug)) {
        await this.repo.upsertTemplate({
          id: `tpl-builtin-${userId}-${seed.slug}`,
          userId,
          slug: seed.slug,
          title: seed.title,
          description: seed.description,
          category: seed.category,
          isBuiltin: true,
          steps: seed.steps,
          createdAt: now,
          updatedAt: now,
        });
      }
    }

    existing = await this.repo.listTemplates(userId);
    this.cache.set(userId, existing);
    return existing;
  }

  async saveCustomTemplate(params: {
    userId: string;
    title: string;
    description: string;
    category: WorkflowDomainCategory;
    steps: WorkflowTemplateStepSpec[];
    existingSlug?: string;
  }): Promise<WorkflowTemplateRecord> {
    const now = new Date().toISOString();
    const slug =
      params.existingSlug ||
      params.title
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '_')
        .replace(/^_+|_+$/g, '')
        .slice(0, 48) ||
      `custom_${Date.now()}`;
    const tpl: WorkflowTemplateRecord = {
      id: `tpl-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      userId: params.userId,
      slug,
      title: params.title.trim(),
      description: params.description.trim(),
      category: params.category,
      isBuiltin: false,
      steps: params.steps,
      createdAt: now,
      updatedAt: now,
    };
    await this.repo.upsertTemplate(tpl);
    this.cache.delete(params.userId);
    return tpl;
  }

  async deleteCustomTemplate(userId: string, templateId: string): Promise<boolean> {
    const ok = await this.repo.deleteTemplate(userId, templateId);
    this.cache.delete(userId);
    return ok;
  }

  clearCache(): void {
    this.cache.clear();
  }
}
