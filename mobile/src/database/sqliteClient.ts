import * as SQLite from 'expo-sqlite';

import { logger } from '@/core/logger';
import { runMigrations } from './migrations';

export const LUNA_DB_NAME = 'luna_local.db';

export interface SqliteExecutor {
  execAsync(source: string): Promise<void>;
  runAsync(source: string, ...params: SQLite.SQLiteBindValue[]): Promise<{ changes: number }>;
  getAllAsync<T>(source: string, ...params: SQLite.SQLiteBindValue[]): Promise<T[]>;
  getFirstAsync<T>(source: string, ...params: SQLite.SQLiteBindValue[]): Promise<T | null>;
}

let dbPromise: Promise<SqliteExecutor> | null = null;

export async function initializeDatabase(db: SqliteExecutor): Promise<void> {
  await db.execAsync('PRAGMA journal_mode = WAL;');
  await runMigrations(db);
}

export async function getLunaDatabase(): Promise<SqliteExecutor> {
  if (!dbPromise) {
    dbPromise = (async () => {
      const db = await SQLite.openDatabaseAsync(LUNA_DB_NAME);
      await initializeDatabase(db);
      logger.info('SQLite', 'Initialized local SQLite database with migrations', {
        name: LUNA_DB_NAME,
      });
      return db;
    })();
  }
  return dbPromise;
}

export function resetDatabaseHandleForTesting(): void {
  dbPromise = null;
}
