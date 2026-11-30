import type Database from 'better-sqlite3';
import crypto from 'node:crypto';
import { now } from '../db/database';
import type { Job, JobItem, JobStatus, JobType } from '../domain/types';

interface JobRow {
  id: string;
  type: JobType;
  status: JobStatus;
  total: number;
  completed: number;
  succeeded: number;
  failed: number;
  cancelled: number;
  options_json: string;
  created_at: string;
  finished_at: string | null;
}

interface JobItemRow {
  id: number;
  job_id: string;
  photo_id: string | null;
  status: string;
  error: string | null;
  result_json: string | null;
  created_at: string;
  finished_at: string | null;
}

export class JobRepository {
  constructor(private readonly db: Database.Database) {}

  create(type: JobType, photoIds: Array<string | null>, options: Record<string, unknown>): Job {
    const id = crypto.randomUUID();
    const createdAt = now();
    const insertItem = this.db.prepare(
      `INSERT INTO job_items (job_id, photo_id, status, created_at) VALUES (?, ?, 'queued', ?)`,
    );
    this.db.transaction(() => {
      this.db
        .prepare(
          `INSERT INTO jobs (id, type, status, total, completed, succeeded, failed, cancelled, options_json, created_at)
           VALUES (?, ?, 'queued', ?, 0, 0, 0, 0, ?, ?)`,
        )
        .run(id, type, photoIds.length, JSON.stringify(options), createdAt);
      for (const photoId of photoIds) insertItem.run(id, photoId, createdAt);
    })();
    return this.get(id)!;
  }

  setStatus(id: string, status: JobStatus): void {
    this.db
      .prepare(
        `UPDATE jobs SET status = ?, finished_at = CASE WHEN ? IN ('completed','failed','cancelled') THEN ? ELSE finished_at END
         WHERE id = ?`,
      )
      .run(status, status, now(), id);
  }

  increment(id: string, result: 'success' | 'failed'): void {
    this.db
      .prepare(
        `UPDATE jobs SET completed = completed + 1,
           succeeded = succeeded + ?, failed = failed + ? WHERE id = ?`,
      )
      .run(result === 'success' ? 1 : 0, result === 'failed' ? 1 : 0, id);
  }

  markCancelled(id: string): void {
    this.db.prepare('UPDATE jobs SET cancelled = 1 WHERE id = ?').run(id);
  }

  updateItem(
    itemId: number,
    status: string,
    error: string | null,
    result?: unknown,
  ): void {
    this.db
      .prepare(
        `UPDATE job_items SET status = ?, error = ?, result_json = ?, finished_at = ? WHERE id = ?`,
      )
      .run(status, error, result === undefined ? null : JSON.stringify(result), now(), itemId);
  }

  get(id: string): Job | null {
    const row = this.db.prepare('SELECT * FROM jobs WHERE id = ?').get(id) as JobRow | undefined;
    if (!row) return null;
    const items = this.db
      .prepare('SELECT * FROM job_items WHERE job_id = ? ORDER BY id ASC')
      .all(id) as JobItemRow[];
    return {
      id: row.id,
      type: row.type,
      status: row.status,
      total: row.total,
      completed: row.completed,
      succeeded: row.succeeded,
      failed: row.failed,
      cancelled: Boolean(row.cancelled),
      options: JSON.parse(row.options_json) as Record<string, unknown>,
      createdAt: row.created_at,
      finishedAt: row.finished_at,
      items: items.map(
        (item): JobItem => ({
          id: item.id,
          jobId: item.job_id,
          photoId: item.photo_id,
          status: item.status,
          error: item.error,
          result: item.result_json ? (JSON.parse(item.result_json) as unknown) : null,
          createdAt: item.created_at,
          finishedAt: item.finished_at,
        }),
      ),
    };
  }

  listRecent(limit = 20): Job[] {
    const ids = this.db
      .prepare('SELECT id FROM jobs ORDER BY created_at DESC LIMIT ?')
      .all(limit) as Array<{ id: string }>;
    return ids.map((row) => this.get(row.id)).filter((job): job is Job => Boolean(job));
  }
}
