import type Database from 'better-sqlite3';
import { now } from '../db/database';
import { DEFAULT_SETTINGS, DOUBAO_DESKTOP_MODEL, type AppSettings } from '../domain/types';
import { canonicalJson, sha256String } from '../util/hash';

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function deepMerge<T>(base: T, patch: unknown): T {
  if (!isObject(patch) || !isObject(base)) return (patch === undefined ? base : patch) as T;
  const result: Record<string, unknown> = { ...(base as Record<string, unknown>) };
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) continue;
    const current = result[key];
    if (isObject(current) && isObject(value)) {
      result[key] = deepMerge(current, value);
    } else {
      result[key] = value;
    }
  }
  return result as T;
}

export class SettingsStore {
  constructor(private readonly db: Database.Database) {}

  get(): AppSettings {
    const row = this.db.prepare('SELECT value_json FROM settings WHERE key = ?').get('app') as
      | { value_json: string }
      | undefined;
    if (!row) return structuredClone(DEFAULT_SETTINGS);
    try {
      const stored = JSON.parse(row.value_json) as unknown;
      const merged = deepMerge(structuredClone(DEFAULT_SETTINGS), stored);
      const doubao = merged.ai.providers.doubao;
      doubao.baseUrl = '';
      doubao.model = DOUBAO_DESKTOP_MODEL;
      doubao.concurrency = 1;
      doubao.timeoutMs = Math.max(60_000, doubao.timeoutMs || 180_000);
      doubao.exePath = doubao.exePath || DEFAULT_SETTINGS.ai.providers.doubao.exePath;
      doubao.cdpPort = doubao.cdpPort || 9333;
      doubao.autoRestart = doubao.autoRestart !== false;
      return merged;
    } catch {
      return structuredClone(DEFAULT_SETTINGS);
    }
  }

  update(patch: unknown): AppSettings {
    const next = deepMerge(this.get(), patch);
    this.db
      .prepare(
        `INSERT INTO settings (key, value_json, updated_at) VALUES ('app', ?, ?)
         ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
      )
      .run(canonicalJson(next), now());
    return next;
  }

  save(next: AppSettings): AppSettings {
    this.db
      .prepare(
        `INSERT INTO settings (key, value_json, updated_at) VALUES ('app', ?, ?)
         ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
      )
      .run(canonicalJson(next), now());
    return next;
  }

  thresholdHash(): string {
    return sha256String(canonicalJson(this.get().localScore));
  }
}
