import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { KvStore } from '../../shared/remote';

export function openDb(file: string): DatabaseSync {
  mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON;');
  return db;
}

/** Estado de um sistema simulado: um arquivo SQLite por sistema, sobrevive a restart. */
export class SqliteKv implements KvStore {
  private readonly get_: ReturnType<DatabaseSync['prepare']>;
  private readonly set_: ReturnType<DatabaseSync['prepare']>;
  constructor(db: DatabaseSync) {
    db.exec('CREATE TABLE IF NOT EXISTS kv (kind TEXT NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL, PRIMARY KEY (kind, key))');
    this.get_ = db.prepare('SELECT value FROM kv WHERE kind = ? AND key = ?');
    this.set_ = db.prepare('INSERT INTO kv (kind, key, value) VALUES (?, ?, ?) ON CONFLICT (kind, key) DO UPDATE SET value = excluded.value');
  }
  get(kind: string, key: string): unknown | undefined {
    const row = this.get_.get(kind, key) as { value: string } | undefined;
    return row ? JSON.parse(row.value) : undefined;
  }
  set(kind: string, key: string, value: unknown): void {
    this.set_.run(kind, key, JSON.stringify(value));
  }
}

export { MemoryKv } from '../../shared/kv';
