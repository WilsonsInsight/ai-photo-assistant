import type Database from 'better-sqlite3';
import type { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { DB_PATH } from '../config';

export interface Migration {
  version: number;
  name: string;
  sql: string;
}

export const MIGRATIONS: Migration[] = [
  {
    version: 1,
    name: 'initial library schema',
    sql: `
CREATE TABLE photos (
  id TEXT PRIMARY KEY,
  path TEXT NOT NULL UNIQUE,
  filename TEXT NOT NULL,
  ext TEXT NOT NULL,
  content_hash TEXT NOT NULL,
  file_size INTEGER NOT NULL,
  width INTEGER,
  height INTEGER,
  orientation INTEGER,
  imported_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  missing INTEGER NOT NULL DEFAULT 0,
  colored INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX idx_photos_hash ON photos(content_hash);
CREATE INDEX idx_photos_missing ON photos(missing);

CREATE TABLE local_scores (
  photo_id TEXT PRIMARY KEY REFERENCES photos(id) ON DELETE CASCADE,
  score INTEGER NOT NULL CHECK(score BETWEEN 1 AND 10),
  details_json TEXT NOT NULL,
  algorithm_version TEXT NOT NULL,
  threshold_hash TEXT NOT NULL,
  content_hash TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE ai_scores (
  photo_id TEXT PRIMARY KEY REFERENCES photos(id) ON DELETE CASCADE,
  score INTEGER NOT NULL CHECK(score BETWEEN 1 AND 10),
  reason TEXT NOT NULL,
  dimensions_json TEXT NOT NULL,
  provider TEXT NOT NULL,
  model TEXT NOT NULL,
  prompt_version TEXT NOT NULL,
  content_hash TEXT NOT NULL,
  usage_json TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE manual_scores (
  photo_id TEXT PRIMARY KEY REFERENCES photos(id) ON DELETE CASCADE,
  score INTEGER NOT NULL CHECK(score BETWEEN 1 AND 10),
  note TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE tags (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  photo_id TEXT NOT NULL REFERENCES photos(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  normalized TEXT NOT NULL,
  source TEXT NOT NULL CHECK(source IN ('ai','manual')),
  created_at TEXT NOT NULL,
  UNIQUE(photo_id, normalized)
);
CREATE INDEX idx_tags_normalized ON tags(normalized);

CREATE TABLE grading_plans (
  id TEXT PRIMARY KEY,
  photo_id TEXT NOT NULL REFERENCES photos(id) ON DELETE CASCADE,
  schema_version INTEGER NOT NULL,
  params_json TEXT NOT NULL,
  source TEXT NOT NULL CHECK(source IN ('ai','style','manual','neutral')),
  style_name TEXT,
  style_reason TEXT,
  provider TEXT,
  model TEXT,
  content_hash TEXT,
  usage_json TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_grading_photo ON grading_plans(photo_id, created_at);

CREATE TABLE photo_grading (
  photo_id TEXT PRIMARY KEY REFERENCES photos(id) ON DELETE CASCADE,
  plan_id TEXT NOT NULL REFERENCES grading_plans(id) ON DELETE CASCADE,
  applied_at TEXT NOT NULL
);

CREATE TABLE crop_plans (
  id TEXT PRIMARY KEY,
  photo_id TEXT NOT NULL REFERENCES photos(id) ON DELETE CASCADE,
  x REAL NOT NULL,
  y REAL NOT NULL,
  width REAL NOT NULL,
  height REAL NOT NULL,
  aspect TEXT NOT NULL,
  reason TEXT NOT NULL,
  confidence REAL,
  source TEXT NOT NULL CHECK(source IN ('ai','manual')),
  content_hash TEXT,
  usage_json TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_crop_photo ON crop_plans(photo_id, created_at);

CREATE TABLE photo_crop (
  photo_id TEXT PRIMARY KEY REFERENCES photos(id) ON DELETE CASCADE,
  plan_id TEXT NOT NULL REFERENCES crop_plans(id) ON DELETE CASCADE,
  applied_at TEXT NOT NULL
);

CREATE TABLE exports (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  output_dir TEXT NOT NULL,
  format TEXT NOT NULL,
  quality INTEGER NOT NULL,
  status TEXT NOT NULL,
  total INTEGER NOT NULL,
  succeeded INTEGER NOT NULL DEFAULT 0,
  failed INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  finished_at TEXT
);

CREATE TABLE export_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  export_id TEXT NOT NULL REFERENCES exports(id) ON DELETE CASCADE,
  photo_id TEXT NOT NULL REFERENCES photos(id) ON DELETE CASCADE,
  status TEXT NOT NULL,
  output_path TEXT,
  error TEXT,
  plan_id TEXT,
  crop_plan_id TEXT
);
CREATE INDEX idx_export_items ON export_items(export_id);

CREATE TABLE captions (
  id TEXT PRIMARY KEY,
  export_id TEXT NOT NULL UNIQUE REFERENCES exports(id) ON DELETE CASCADE,
  text TEXT,
  status TEXT NOT NULL,
  provider TEXT,
  model TEXT,
  usage_json TEXT,
  error TEXT,
  edited INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE style_recommendations (
  id TEXT PRIMARY KEY,
  photo_id TEXT NOT NULL REFERENCES photos(id) ON DELETE CASCADE,
  theme TEXT NOT NULL,
  certainty REAL NOT NULL,
  recommendations_json TEXT NOT NULL,
  provider TEXT NOT NULL,
  model TEXT NOT NULL,
  usage_json TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_style_photo ON style_recommendations(photo_id, created_at);

CREATE TABLE ai_cache (
  cache_key TEXT PRIMARY KEY,
  task TEXT NOT NULL,
  photo_id TEXT,
  content_hash TEXT,
  provider TEXT NOT NULL,
  model TEXT NOT NULL,
  params_hash TEXT,
  response_json TEXT NOT NULL,
  usage_json TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_ai_cache_photo ON ai_cache(photo_id, task);

CREATE TABLE ai_errors (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  photo_id TEXT,
  task TEXT NOT NULL,
  provider TEXT NOT NULL,
  model TEXT NOT NULL,
  error TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE jobs (
  id TEXT PRIMARY KEY,
  type TEXT NOT NULL,
  status TEXT NOT NULL,
  total INTEGER NOT NULL,
  completed INTEGER NOT NULL DEFAULT 0,
  succeeded INTEGER NOT NULL DEFAULT 0,
  failed INTEGER NOT NULL DEFAULT 0,
  cancelled INTEGER NOT NULL DEFAULT 0,
  options_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  finished_at TEXT
);

CREATE TABLE job_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  job_id TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  photo_id TEXT,
  status TEXT NOT NULL,
  error TEXT,
  result_json TEXT,
  created_at TEXT NOT NULL,
  finished_at TEXT
);
CREATE INDEX idx_job_items ON job_items(job_id);

CREATE TABLE settings (
  key TEXT PRIMARY KEY,
  value_json TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE secrets (
  key TEXT PRIMARY KEY,
  value_encrypted TEXT NOT NULL,
  scheme TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
`,
  },
  {
    version: 2,
    name: 'camera appearance and embedded preview matching',
    sql: `
ALTER TABLE photos ADD COLUMN camera_make TEXT;
ALTER TABLE photos ADD COLUMN camera_model TEXT;
ALTER TABLE photos ADD COLUMN camera_look TEXT NOT NULL DEFAULT 'auto';
CREATE TABLE camera_looks (
  photo_id TEXT PRIMARY KEY REFERENCES photos(id) ON DELETE CASCADE,
  content_hash TEXT NOT NULL,
  look_json TEXT NOT NULL,
  created_at TEXT NOT NULL
);
`,
  },
  {
    version: 3,
    name: 'albums',
    sql: `
CREATE TABLE albums (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE album_photos (
  album_id TEXT NOT NULL REFERENCES albums(id) ON DELETE CASCADE,
  photo_id TEXT NOT NULL REFERENCES photos(id) ON DELETE CASCADE,
  added_at TEXT NOT NULL,
  PRIMARY KEY (album_id, photo_id)
);
CREATE INDEX idx_album_photos_photo ON album_photos(photo_id);
`,
  },
];

interface CompatStatement {
  run(...params: unknown[]): { changes: number | bigint; lastInsertRowid: number | bigint };
  get(...params: unknown[]): unknown;
  all(...params: unknown[]): unknown[];
}

/**
 * Minimal better-sqlite3-compatible wrapper around Electron/Node's built-in node:sqlite.
 * The desktop build uses this to avoid a native addon compiled for a different Node ABI.
 */
class NodeSqliteAdapter {
  private depth = 0;

  constructor(private readonly db: DatabaseSync) {}

  prepare(sql: string): CompatStatement {
    return this.db.prepare(sql) as unknown as CompatStatement;
  }

  exec(sql: string): void {
    this.db.exec(sql);
  }

  pragma(expr: string, options?: { simple?: boolean }): unknown {
    if (options?.simple) {
      const row = this.db.prepare(`PRAGMA ${expr}`).get() as Record<string, unknown> | undefined;
      return row ? Object.values(row)[0] : undefined;
    }
    if (expr.includes('=')) {
      this.db.exec(`PRAGMA ${expr}`);
      return undefined;
    }
    return this.db.prepare(`PRAGMA ${expr}`).all();
  }

  transaction<T extends (...args: never[]) => unknown>(fn: T): (...args: Parameters<T>) => ReturnType<T> {
    return (...args: Parameters<T>): ReturnType<T> => {
      if (this.depth > 0) return fn(...args) as ReturnType<T>;
      this.exec('BEGIN');
      this.depth += 1;
      try {
        const result = fn(...args) as ReturnType<T>;
        this.exec('COMMIT');
        return result;
      } catch (error) {
        try {
          this.exec('ROLLBACK');
        } catch {
          // The original error is more useful than a rollback failure.
        }
        throw error;
      } finally {
        this.depth -= 1;
      }
    };
  }

  close(): void {
    this.db.close();
  }
}

function createDatabase(dbPath: string): Database.Database {
  if (process.env.AIPA_SQLITE === 'node') {
    const { DatabaseSync: SyncDatabase } = require('node:sqlite') as typeof import('node:sqlite');
    return new NodeSqliteAdapter(new SyncDatabase(dbPath)) as unknown as Database.Database;
  }
  const BetterSqlite3 = require('better-sqlite3') as typeof Database;
  return new BetterSqlite3(dbPath);
}

export function openDatabase(dbPath = DB_PATH, dataDir = path.dirname(dbPath)): Database.Database {
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(path.join(dataDir, 'thumbs'), { recursive: true });
  fs.mkdirSync(path.join(dataDir, 'previews'), { recursive: true });
  fs.mkdirSync(path.join(dataDir, 'tmp'), { recursive: true });
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });

  const db = createDatabase(dbPath);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');
  migrate(db);
  return db;
}

export function migrate(db: Database.Database): void {
  const current = Number(db.pragma('user_version', { simple: true }) || 0);
  for (const migration of MIGRATIONS) {
    if (migration.version <= current) continue;
    const run = db.transaction(() => {
      db.exec(migration.sql);
      db.pragma(`user_version = ${migration.version}`);
    });
    run();
  }
}

export function now(): string {
  return new Date().toISOString();
}
