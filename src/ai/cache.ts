import type Database from 'better-sqlite3';
import { now } from '../db/database';
import type { TokenUsage } from '../domain/types';
import { canonicalJson, sha256String } from '../util/hash';

export interface CachedAiResponse {
  json: unknown;
  usage: TokenUsage | null;
}

export function aiCacheKey(parts: Record<string, unknown>): string {
  return sha256String(canonicalJson(parts));
}

export class AiCache {
  constructor(private readonly db: Database.Database) {}

  get(key: string): CachedAiResponse | null {
    const row = this.db
      .prepare('SELECT response_json, usage_json FROM ai_cache WHERE cache_key = ?')
      .get(key) as { response_json: string; usage_json: string | null } | undefined;
    if (!row) return null;
    try {
      return {
        json: JSON.parse(row.response_json) as unknown,
        usage: row.usage_json ? (JSON.parse(row.usage_json) as TokenUsage) : null,
      };
    } catch {
      return null;
    }
  }

  set(input: {
    key: string;
    task: string;
    photoId: string | null;
    contentHash: string | null;
    provider: string;
    model: string;
    paramsHash: string | null;
    json: unknown;
    usage: TokenUsage | null;
  }): void {
    this.db
      .prepare(
        `INSERT INTO ai_cache (cache_key, task, photo_id, content_hash, provider, model, params_hash,
           response_json, usage_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(cache_key) DO UPDATE SET response_json = excluded.response_json,
           usage_json = excluded.usage_json, created_at = excluded.created_at`,
      )
      .run(
        input.key,
        input.task,
        input.photoId,
        input.contentHash,
        input.provider,
        input.model,
        input.paramsHash,
        JSON.stringify(input.json),
        input.usage ? JSON.stringify(input.usage) : null,
        now(),
      );
  }
}
