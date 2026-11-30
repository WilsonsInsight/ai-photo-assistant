import { EventEmitter } from 'node:events';
import type Database from 'better-sqlite3';
import type { Job, JobStatus, JobType } from '../domain/types';
import type { JobRepository } from '../repositories/jobRepo';

export class NotReadyError extends Error {
  readonly status = 'not_ready';
}

export interface JobRunnerContext {
  jobId: string;
  itemId: number;
  photoId: string | null;
  signal: AbortSignal;
}

export type JobRunner = (
  photoId: string | null,
  context: JobRunnerContext,
) => Promise<unknown>;

interface ActiveJob {
  controller: AbortController;
  cancelled: boolean;
  done: Promise<void>;
  resolveDone: () => void;
}

export class JobService {
  private readonly emitter = new EventEmitter();
  private readonly active = new Map<string, ActiveJob>();

  constructor(
    private readonly db: Database.Database,
    private readonly jobs: JobRepository,
  ) {
    this.emitter.setMaxListeners(200);
  }

  start(input: {
    type: JobType;
    photoIds: Array<string | null>;
    options: Record<string, unknown>;
    concurrency: number;
    runner: JobRunner;
    onFinished?: (job: Job) => void | Promise<void>;
  }): Job {
    const job = this.jobs.create(input.type, input.photoIds, input.options);
    this.jobs.setStatus(job.id, 'running');
    const { promise, resolve } = Promise.withResolvers<void>();
    const active: ActiveJob = {
      controller: new AbortController(),
      cancelled: false,
      done: promise,
      resolveDone: resolve,
    };
    this.active.set(job.id, active);
    this.emit(job.id);
    void this.execute(job.id, input.runner, input.concurrency, active)
      .then(async () => {
        const finished = this.jobs.get(job.id);
        if (finished && input.onFinished) {
          try {
            await input.onFinished(finished);
          } catch {
            // Post-export extras (captions) must never change export results.
          }
        }
      })
      .finally(() => {
        active.resolveDone();
        this.active.delete(job.id);
        this.emit(job.id);
      });
    return this.jobs.get(job.id)!;
  }

  private async execute(
    jobId: string,
    runner: JobRunner,
    concurrency: number,
    active: ActiveJob,
  ): Promise<void> {
    const job = this.jobs.get(jobId);
    if (!job) return;
    const queue = job.items.map((item) => ({
      id: item.id,
      photoId: item.photoId,
    }));
    let cursor = 0;
    const limit = Math.max(1, Math.min(8, concurrency));
    const workers = Array.from({ length: Math.min(limit, queue.length) }, async () => {
      for (;;) {
        if (active.cancelled) return;
        const index = cursor;
        cursor += 1;
        if (index >= queue.length) return;
        const item = queue[index];
        this.jobs.updateItem(item.id, 'running', null);
        this.emit(jobId);
        try {
          const result = await runner(item.photoId, {
            jobId,
            itemId: item.id,
            photoId: item.photoId,
            signal: active.controller.signal,
          });
          if (active.cancelled) {
            this.jobs.updateItem(item.id, 'skipped', '任务已取消', result);
          } else {
            this.jobs.updateItem(item.id, 'success', null, result);
            this.jobs.increment(jobId, 'success');
          }
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          const status =
            error instanceof NotReadyError ? 'not_ready' : active.cancelled ? 'cancelled' : 'failed';
          this.jobs.updateItem(item.id, status, message);
          if (status !== 'cancelled') this.jobs.increment(jobId, 'failed');
        }
        this.emit(jobId);
      }
    });
    await Promise.all(workers);
    if (active.cancelled) {
      for (const item of queue.slice(cursor)) {
        this.jobs.updateItem(item.id, 'skipped', '任务已取消');
      }
      this.jobs.markCancelled(jobId);
      this.jobs.setStatus(jobId, 'cancelled');
    } else {
      const finished = this.jobs.get(jobId);
      const status: JobStatus =
        finished && finished.succeeded > 0 ? 'completed' : finished && finished.total > 0 ? 'failed' : 'completed';
      this.jobs.setStatus(jobId, status);
    }
  }

  cancel(jobId: string): boolean {
    const active = this.active.get(jobId);
    if (!active || active.cancelled) return false;
    active.cancelled = true;
    active.controller.abort();
    const job = this.jobs.get(jobId);
    if (job) {
      for (const item of job.items) {
        if (item.status === 'queued' || item.status === 'running') {
          if (item.status === 'queued') {
            this.jobs.updateItem(item.id, 'skipped', '任务已取消');
          }
        }
      }
    }
    this.emit(jobId);
    return true;
  }

  get(jobId: string): Job | null {
    return this.jobs.get(jobId);
  }

  listRecent(limit = 20): Job[] {
    return this.jobs.listRecent(limit);
  }

  async wait(jobId: string): Promise<void> {
    const active = this.active.get(jobId);
    if (active) await active.done;
  }

  onUpdate(jobId: string, listener: () => void): () => void {
    const event = `job:${jobId}`;
    this.emitter.on(event, listener);
    return () => this.emitter.off(event, listener);
  }

  private emit(jobId: string): void {
    this.emitter.emit(`job:${jobId}`);
  }
}
