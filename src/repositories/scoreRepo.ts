import type Database from 'better-sqlite3';
import { now } from '../db/database';
import type {
  AiScore,
  LocalScore,
  LocalScoreDetails,
  ManualScore,
  TokenUsage,
} from '../domain/types';

export class ScoreRepository {
  constructor(private readonly db: Database.Database) {}

  getLocal(photoId: string): (LocalScore & { algorithmVersion: string; thresholdHash: string }) | null {
    const row = this.db.prepare('SELECT * FROM local_scores WHERE photo_id = ?').get(photoId) as
      | {
          photo_id: string;
          score: number;
          details_json: string;
          algorithm_version: string;
          threshold_hash: string;
          content_hash: string;
          created_at: string;
        }
      | undefined;
    if (!row) return null;
    return {
      photoId: row.photo_id,
      score: row.score,
      details: JSON.parse(row.details_json) as LocalScoreDetails,
      contentHash: row.content_hash,
      createdAt: row.created_at,
      algorithmVersion: row.algorithm_version,
      thresholdHash: row.threshold_hash,
    };
  }

  upsertLocal(input: {
    photoId: string;
    score: number;
    details: LocalScoreDetails;
    algorithmVersion: string;
    thresholdHash: string;
    contentHash: string;
  }): void {
    this.db
      .prepare(
        `INSERT INTO local_scores (photo_id, score, details_json, algorithm_version, threshold_hash, content_hash, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(photo_id) DO UPDATE SET score = excluded.score, details_json = excluded.details_json,
           algorithm_version = excluded.algorithm_version, threshold_hash = excluded.threshold_hash,
           content_hash = excluded.content_hash, created_at = excluded.created_at`,
      )
      .run(
        input.photoId,
        input.score,
        JSON.stringify(input.details),
        input.algorithmVersion,
        input.thresholdHash,
        input.contentHash,
        now(),
      );
  }

  getAi(photoId: string): AiScore | null {
    const row = this.db.prepare('SELECT * FROM ai_scores WHERE photo_id = ?').get(photoId) as
      | {
          photo_id: string;
          score: number;
          reason: string;
          dimensions_json: string;
          provider: string;
          model: string;
          prompt_version: string;
          content_hash: string;
          usage_json: string | null;
          created_at: string;
        }
      | undefined;
    if (!row) return null;
    return {
      photoId: row.photo_id,
      score: row.score,
      reason: row.reason,
      dimensions: JSON.parse(row.dimensions_json) as Record<string, number>,
      provider: row.provider,
      model: row.model,
      promptVersion: row.prompt_version,
      contentHash: row.content_hash,
      usage: row.usage_json ? (JSON.parse(row.usage_json) as TokenUsage) : null,
      createdAt: row.created_at,
    };
  }

  upsertAi(input: {
    photoId: string;
    score: number;
    reason: string;
    dimensions: Record<string, number>;
    provider: string;
    model: string;
    promptVersion: string;
    contentHash: string;
    usage: TokenUsage | null;
  }): void {
    this.db
      .prepare(
        `INSERT INTO ai_scores (photo_id, score, reason, dimensions_json, provider, model, prompt_version,
           content_hash, usage_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(photo_id) DO UPDATE SET score = excluded.score, reason = excluded.reason,
           dimensions_json = excluded.dimensions_json, provider = excluded.provider, model = excluded.model,
           prompt_version = excluded.prompt_version, content_hash = excluded.content_hash,
           usage_json = excluded.usage_json, created_at = excluded.created_at`,
      )
      .run(
        input.photoId,
        input.score,
        input.reason,
        JSON.stringify(input.dimensions),
        input.provider,
        input.model,
        input.promptVersion,
        input.contentHash,
        input.usage ? JSON.stringify(input.usage) : null,
        now(),
      );
  }

  getManual(photoId: string): ManualScore | null {
    const row = this.db.prepare('SELECT * FROM manual_scores WHERE photo_id = ?').get(photoId) as
      | { photo_id: string; score: number; note: string | null; created_at: string; updated_at: string }
      | undefined;
    if (!row) return null;
    return {
      photoId: row.photo_id,
      score: row.score,
      note: row.note,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  setManual(photoId: string, score: number, note: string | null): ManualScore {
    if (!Number.isInteger(score) || score < 1 || score > 10) {
      throw new Error('人工评分必须是 1～10 的整数');
    }
    const timestamp = now();
    this.db
      .prepare(
        `INSERT INTO manual_scores (photo_id, score, note, created_at, updated_at) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(photo_id) DO UPDATE SET score = excluded.score, note = excluded.note,
           updated_at = excluded.updated_at`,
      )
      .run(photoId, score, note, timestamp, timestamp);
    return { photoId, score, note, createdAt: timestamp, updatedAt: timestamp };
  }

  clearManual(photoId: string): void {
    this.db.prepare('DELETE FROM manual_scores WHERE photo_id = ?').run(photoId);
  }

  recordError(input: {
    photoId: string | null;
    task: string;
    provider: string;
    model: string;
    error: string;
  }): void {
    this.db
      .prepare(
        `INSERT INTO ai_errors (photo_id, task, provider, model, error, created_at) VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(input.photoId, input.task, input.provider, input.model, input.error, now());
  }
}
