import { logger } from '@/core/logger';
import type { SqliteExecutor } from './sqliteClient';

interface MigrationDefinition {
  version: number;
  name: string;
  up: (db: SqliteExecutor) => Promise<void>;
}

interface TableColumnInfo {
  name: string;
}

async function ensureTaskColumn(
  db: SqliteExecutor,
  existingColumns: Set<string>,
  columnName: string,
  columnDefinition: string,
): Promise<void> {
  if (!existingColumns.has(columnName)) {
    await db.execAsync(`ALTER TABLE tasks ADD COLUMN ${columnName} ${columnDefinition};`);
    existingColumns.add(columnName);
  }
}

export const PHASE2_MIGRATIONS: readonly MigrationDefinition[] = [
  {
    version: 1,
    name: 'v1_initial_tasks',
    up: async (db) => {
      await db.execAsync(`
        CREATE TABLE IF NOT EXISTS tasks (
          id TEXT PRIMARY KEY NOT NULL,
          title TEXT NOT NULL,
          notes TEXT,
          priority TEXT NOT NULL CHECK(priority IN ('low', 'medium', 'high', 'critical')),
          status TEXT NOT NULL CHECK(status IN ('pending', 'completed')),
          deadline TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          completed_at TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_tasks_status ON tasks(status);
        CREATE INDEX IF NOT EXISTS idx_tasks_deadline ON tasks(deadline);
      `);
    },
  },
  {
    version: 2,
    name: 'v2_intelligent_task_engine',
    up: async (db) => {
      const columns = await db.getAllAsync<TableColumnInfo>('PRAGMA table_info(tasks);');
      const existing = new Set(columns.map((col) => col.name));

      await ensureTaskColumn(db, existing, 'category', "TEXT NOT NULL DEFAULT 'general'");
      await ensureTaskColumn(db, existing, 'estimated_minutes', 'INTEGER');
      await ensureTaskColumn(db, existing, 'recurrence_rule', "TEXT NOT NULL DEFAULT 'none'");
      await ensureTaskColumn(
        db,
        existing,
        'recurrence_interval',
        'INTEGER NOT NULL DEFAULT 1',
      );
      await ensureTaskColumn(db, existing, 'reminder_at', 'TEXT');
      await ensureTaskColumn(db, existing, 'snoozed_until', 'TEXT');
      await ensureTaskColumn(db, existing, 'reminder_notification_id', 'TEXT');

      await db.execAsync(`
        CREATE TABLE IF NOT EXISTS subtasks (
          id TEXT PRIMARY KEY NOT NULL,
          task_id TEXT NOT NULL,
          title TEXT NOT NULL,
          completed INTEGER NOT NULL DEFAULT 0,
          sort_order INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          FOREIGN KEY(task_id) REFERENCES tasks(id) ON DELETE CASCADE
        );
        CREATE INDEX IF NOT EXISTS idx_subtasks_task_id ON subtasks(task_id);

        CREATE TABLE IF NOT EXISTS reminders (
          id TEXT PRIMARY KEY NOT NULL,
          task_id TEXT,
          kind TEXT NOT NULL,
          scheduled_for TEXT NOT NULL,
          notification_id TEXT,
          status TEXT NOT NULL CHECK(status IN ('scheduled', 'snoozed', 'cancelled', 'completed')),
          dedupe_key TEXT UNIQUE NOT NULL,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_reminders_task_id ON reminders(task_id);
        CREATE INDEX IF NOT EXISTS idx_reminders_status ON reminders(status);

        CREATE TABLE IF NOT EXISTS domain_events (
          id TEXT PRIMARY KEY NOT NULL,
          type TEXT NOT NULL,
          entity_id TEXT,
          dedupe_key TEXT UNIQUE NOT NULL,
          payload_json TEXT NOT NULL,
          created_at TEXT NOT NULL,
          processed_at TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_domain_events_type ON domain_events(type);
        CREATE INDEX IF NOT EXISTS idx_domain_events_created_at ON domain_events(created_at);

        CREATE TABLE IF NOT EXISTS preferences (
          key TEXT PRIMARY KEY NOT NULL,
          value_json TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
      `);
    },
  },
  {
    version: 3,
    name: 'v3_cognitive_conversations',
    up: async (db) => {
      await db.execAsync(`
        CREATE TABLE IF NOT EXISTS conversations (
          id TEXT PRIMARY KEY NOT NULL,
          title TEXT NOT NULL,
          summary TEXT,
          retention_days INTEGER NOT NULL DEFAULT 30,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS conversation_messages (
          id TEXT PRIMARY KEY NOT NULL,
          conversation_id TEXT NOT NULL,
          role TEXT NOT NULL CHECK(role IN ('user', 'assistant')),
          text TEXT NOT NULL,
          model TEXT,
          tool_summary TEXT,
          created_at TEXT NOT NULL,
          FOREIGN KEY(conversation_id) REFERENCES conversations(id) ON DELETE CASCADE
        );
        CREATE INDEX IF NOT EXISTS idx_conv_messages_conv_created
          ON conversation_messages(conversation_id, created_at);
      `);
    },
  },
  {
    version: 4,
    name: 'v4_proactive_intelligence',
    up: async (db) => {
      await db.execAsync(`
        CREATE TABLE IF NOT EXISTS proactive_interventions (
          id TEXT PRIMARY KEY NOT NULL,
          event_id TEXT,
          event_type TEXT NOT NULL,
          category TEXT NOT NULL,
          task_id TEXT,
          priority TEXT NOT NULL CHECK(priority IN ('LOW', 'NORMAL', 'HIGH', 'CRITICAL')),
          reason TEXT NOT NULL,
          message TEXT NOT NULL,
          channel TEXT NOT NULL CHECK(channel IN ('voice', 'notification', 'in_app', 'none')),
          status TEXT NOT NULL CHECK(status IN ('delivered', 'suppressed', 'dismissed', 'responded', 'failed')),
          dedupe_key TEXT NOT NULL UNIQUE,
          user_response TEXT,
          follow_up_status TEXT NOT NULL DEFAULT 'none' CHECK(follow_up_status IN ('none', 'scheduled', 'completed', 'cancelled')),
          used_ai INTEGER NOT NULL DEFAULT 0,
          expires_at TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_proactive_interventions_created
          ON proactive_interventions(created_at);
        CREATE INDEX IF NOT EXISTS idx_proactive_interventions_event_type
          ON proactive_interventions(event_type);

        CREATE TABLE IF NOT EXISTS proactive_follow_ups (
          id TEXT PRIMARY KEY NOT NULL,
          task_id TEXT NOT NULL,
          trigger_event_type TEXT NOT NULL,
          category TEXT NOT NULL,
          next_run_at TEXT NOT NULL,
          attempt_count INTEGER NOT NULL DEFAULT 0,
          max_attempts INTEGER NOT NULL DEFAULT 2,
          status TEXT NOT NULL CHECK(status IN ('scheduled', 'completed', 'cancelled', 'exhausted')),
          last_reason TEXT NOT NULL,
          dedupe_key TEXT NOT NULL UNIQUE,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_proactive_follow_ups_due
          ON proactive_follow_ups(status, next_run_at);

        CREATE TABLE IF NOT EXISTS proactive_cooldowns (
          cooldown_key TEXT PRIMARY KEY NOT NULL,
          last_triggered_at TEXT NOT NULL,
          expires_at TEXT NOT NULL,
          trigger_count_today INTEGER NOT NULL DEFAULT 1,
          date_key TEXT NOT NULL
        );
      `);
    },
  },
  {
    version: 5,
    name: 'v5_memory_cache_and_sync_queue',
    up: async (db) => {
      await db.execAsync(`
        CREATE TABLE IF NOT EXISTS memory_cache (
          id TEXT PRIMARY KEY NOT NULL,
          user_id TEXT NOT NULL,
          category TEXT NOT NULL CHECK(
            category IN (
              'EPISODIC',
              'SEMANTIC',
              'PREFERENCE',
              'PROCEDURAL',
              'GOAL',
              'INSTRUCTION',
              'RELATIONSHIP'
            )
          ),
          title TEXT NOT NULL,
          content TEXT NOT NULL,
          summary TEXT,
          tags_json TEXT NOT NULL DEFAULT '[]',
          importance REAL NOT NULL DEFAULT 0.7,
          confidence REAL NOT NULL DEFAULT 0.9,
          source_type TEXT NOT NULL DEFAULT 'explicit',
          source_conversation_id TEXT,
          pinned INTEGER NOT NULL DEFAULT 0,
          status TEXT NOT NULL DEFAULT 'active' CHECK(
            status IN ('active', 'archived', 'superseded', 'deleted')
          ),
          superseded_by TEXT,
          access_count INTEGER NOT NULL DEFAULT 0,
          last_accessed_at TEXT,
          expires_at TEXT,
          content_hash TEXT NOT NULL,
          sync_state TEXT NOT NULL DEFAULT 'synced' CHECK(
            sync_state IN ('synced', 'pending_upsert', 'pending_delete')
          ),
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_memory_cache_user_status_cat
          ON memory_cache(user_id, status, category);
        CREATE INDEX IF NOT EXISTS idx_memory_cache_user_sync
          ON memory_cache(user_id, sync_state);
        CREATE INDEX IF NOT EXISTS idx_memory_cache_user_hash
          ON memory_cache(user_id, content_hash);

        CREATE TABLE IF NOT EXISTS memory_sync_queue (
          id TEXT PRIMARY KEY NOT NULL,
          user_id TEXT NOT NULL,
          operation TEXT NOT NULL CHECK(operation IN ('upsert', 'delete')),
          memory_id TEXT NOT NULL,
          payload_json TEXT NOT NULL,
          attempts INTEGER NOT NULL DEFAULT 0,
          last_error TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_memory_sync_queue_user
          ON memory_sync_queue(user_id, created_at);

        CREATE TABLE IF NOT EXISTS memory_tombstones (
          memory_id TEXT PRIMARY KEY NOT NULL,
          user_id TEXT NOT NULL,
          reason TEXT NOT NULL DEFAULT 'user_deleted',
          deleted_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS memory_privacy_prefs (
          user_id TEXT PRIMARY KEY NOT NULL,
          memory_enabled INTEGER NOT NULL DEFAULT 1,
          auto_extract_enabled INTEGER NOT NULL DEFAULT 1,
          explicit_only_mode INTEGER NOT NULL DEFAULT 0,
          require_sensitive_confirmation INTEGER NOT NULL DEFAULT 1,
          cloud_sync_enabled INTEGER NOT NULL DEFAULT 1,
          retention_days INTEGER,
          excluded_categories_json TEXT NOT NULL DEFAULT '[]',
          last_synced_at TEXT,
          updated_at TEXT NOT NULL
        );
      `);
    },
  },
  {
    version: 6,
    name: 'v6_workflow_engine',
    up: async (db) => {
      await db.execAsync(`
        CREATE TABLE IF NOT EXISTS workflows (
          id TEXT PRIMARY KEY NOT NULL,
          user_id TEXT NOT NULL DEFAULT 'guest',
          title TEXT NOT NULL,
          objective TEXT NOT NULL,
          category TEXT NOT NULL DEFAULT 'custom',
          priority TEXT NOT NULL DEFAULT 'medium' CHECK(priority IN ('low', 'medium', 'high', 'critical')),
          status TEXT NOT NULL DEFAULT 'DRAFT' CHECK(
            status IN (
              'DRAFT',
              'AWAITING_APPROVAL',
              'READY',
              'RUNNING',
              'WAITING',
              'PAUSED',
              'COMPLETED',
              'FAILED',
              'CANCELLED'
            )
          ),
          plan_version_hash TEXT NOT NULL,
          approved_version_hash TEXT,
          requires_approval INTEGER NOT NULL DEFAULT 0,
          approval_reasons_json TEXT NOT NULL DEFAULT '[]',
          preview_summary TEXT NOT NULL DEFAULT '',
          deadline TEXT,
          progress_percent INTEGER NOT NULL DEFAULT 0,
          current_step_id TEXT,
          failure_reason TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          started_at TEXT,
          completed_at TEXT
        );

        CREATE INDEX IF NOT EXISTS idx_workflows_user_status
          ON workflows(user_id, status, updated_at);

        CREATE TABLE IF NOT EXISTS workflow_steps (
          id TEXT PRIMARY KEY NOT NULL,
          workflow_id TEXT NOT NULL,
          user_id TEXT NOT NULL DEFAULT 'guest',
          step_key TEXT NOT NULL,
          step_order INTEGER NOT NULL DEFAULT 0,
          action_type TEXT NOT NULL,
          title TEXT NOT NULL,
          description TEXT NOT NULL DEFAULT '',
          input_json TEXT NOT NULL DEFAULT '{}',
          output_json TEXT,
          status TEXT NOT NULL DEFAULT 'PENDING' CHECK(
            status IN ('PENDING', 'READY', 'RUNNING', 'WAITING', 'COMPLETED', 'FAILED', 'SKIPPED', 'CANCELLED')
          ),
          condition_if_step_succeeded TEXT,
          idempotency_key TEXT NOT NULL UNIQUE,
          requires_confirmation INTEGER NOT NULL DEFAULT 0,
          retry_count INTEGER NOT NULL DEFAULT 0,
          max_retries INTEGER NOT NULL DEFAULT 2,
          timeout_ms INTEGER NOT NULL DEFAULT 15000,
          error_message TEXT,
          started_at TEXT,
          completed_at TEXT,
          updated_at TEXT NOT NULL,
          FOREIGN KEY (workflow_id) REFERENCES workflows(id) ON DELETE CASCADE
        );

        CREATE INDEX IF NOT EXISTS idx_workflow_steps_wf
          ON workflow_steps(workflow_id, step_order);

        CREATE TABLE IF NOT EXISTS workflow_dependencies (
          id TEXT PRIMARY KEY NOT NULL,
          workflow_id TEXT NOT NULL,
          user_id TEXT NOT NULL DEFAULT 'guest',
          step_id TEXT NOT NULL,
          depends_on_step_id TEXT NOT NULL,
          FOREIGN KEY (workflow_id) REFERENCES workflows(id) ON DELETE CASCADE
        );

        CREATE INDEX IF NOT EXISTS idx_workflow_deps_wf
          ON workflow_dependencies(workflow_id);

        CREATE TABLE IF NOT EXISTS workflow_execution_history (
          id TEXT PRIMARY KEY NOT NULL,
          workflow_id TEXT NOT NULL,
          step_id TEXT,
          user_id TEXT NOT NULL DEFAULT 'guest',
          attempt INTEGER NOT NULL DEFAULT 1,
          status TEXT NOT NULL,
          idempotency_key TEXT NOT NULL,
          detail_json TEXT NOT NULL DEFAULT '{}',
          duration_ms INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL,
          FOREIGN KEY (workflow_id) REFERENCES workflows(id) ON DELETE CASCADE
        );

        CREATE INDEX IF NOT EXISTS idx_workflow_history_wf
          ON workflow_execution_history(workflow_id, created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_workflow_history_idem
          ON workflow_execution_history(idempotency_key, status);

        CREATE TABLE IF NOT EXISTS workflow_approvals (
          id TEXT PRIMARY KEY NOT NULL,
          workflow_id TEXT NOT NULL,
          user_id TEXT NOT NULL DEFAULT 'guest',
          plan_version_hash TEXT NOT NULL,
          decision TEXT NOT NULL CHECK(decision IN ('pending', 'approved', 'rejected', 'invalidated')),
          preview_summary TEXT NOT NULL,
          reasons_json TEXT NOT NULL DEFAULT '[]',
          decided_at TEXT,
          created_at TEXT NOT NULL,
          FOREIGN KEY (workflow_id) REFERENCES workflows(id) ON DELETE CASCADE
        );

        CREATE TABLE IF NOT EXISTS workflow_templates (
          id TEXT PRIMARY KEY NOT NULL,
          user_id TEXT NOT NULL DEFAULT 'guest',
          slug TEXT NOT NULL,
          title TEXT NOT NULL,
          description TEXT NOT NULL,
          category TEXT NOT NULL DEFAULT 'custom',
          is_builtin INTEGER NOT NULL DEFAULT 0,
          steps_json TEXT NOT NULL DEFAULT '[]',
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          UNIQUE(user_id, slug)
        );

        CREATE TABLE IF NOT EXISTS workflow_schedules (
          id TEXT PRIMARY KEY NOT NULL,
          workflow_id TEXT NOT NULL,
          template_id TEXT,
          user_id TEXT NOT NULL DEFAULT 'guest',
          schedule_kind TEXT NOT NULL CHECK(
            schedule_kind IN ('once', 'daily', 'weekly', 'custom', 'task_completed', 'deadline_approaching')
          ),
          cron_or_time TEXT NOT NULL,
          next_run_at TEXT,
          last_run_at TEXT,
          trigger_task_id TEXT,
          trigger_lead_minutes INTEGER NOT NULL DEFAULT 60,
          notification_id TEXT,
          enabled INTEGER NOT NULL DEFAULT 1,
          missed_policy TEXT NOT NULL DEFAULT 'run_once_recover',
          last_dispatched_key TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          FOREIGN KEY (workflow_id) REFERENCES workflows(id) ON DELETE CASCADE
        );

        CREATE INDEX IF NOT EXISTS idx_workflow_schedules_due
          ON workflow_schedules(user_id, enabled, next_run_at);
      `);
    },
  },
];

export async function runMigrations(db: SqliteExecutor): Promise<number[]> {
  await db.execAsync(`
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY NOT NULL,
      name TEXT NOT NULL,
      applied_at TEXT NOT NULL
    );
  `);

  const appliedRows = await db.getAllAsync<{ version: number }>(
    'SELECT version FROM schema_migrations ORDER BY version ASC',
  );
  const appliedVersions = new Set(appliedRows.map((r) => r.version));
  const newlyApplied: number[] = [];

  for (const migration of PHASE2_MIGRATIONS) {
    if (appliedVersions.has(migration.version)) {
      continue;
    }

    await migration.up(db);
    await db.runAsync(
      'INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)',
      migration.version,
      migration.name,
      new Date().toISOString(),
    );
    newlyApplied.push(migration.version);
    logger.info('SQLiteMigration', 'Applied migration', {
      version: migration.version,
      name: migration.name,
    });
  }

  return newlyApplied;
}
