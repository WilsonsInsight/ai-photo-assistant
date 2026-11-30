import { Worker } from 'node:worker_threads';
import fs from 'node:fs';
import { IMAGE_WORKER_PATH, WORKER_COUNT } from '../config';
import type { RenderOptions } from '../image/renderCore';
import type { CameraLook, LocalScoreThresholds } from '../domain/types';
import type { LocalScoreResult } from '../image/localScoreCore';

interface PoolJob {
  id: number;
  message: unknown;
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  signal?: AbortSignal;
  onAbort?: () => void;
}

interface WorkerSlot {
  worker: Worker;
  busy: PoolJob | null;
}

export class ImageWorkerPool {
  private slots: WorkerSlot[] = [];
  private queue: PoolJob[] = [];
  private nextId = 1;
  private closed = false;

  constructor(private readonly size = WORKER_COUNT) {
    if (!fs.existsSync(IMAGE_WORKER_PATH)) {
      throw new Error(`图片工作线程未构建: ${IMAGE_WORKER_PATH}，请先运行 npm run build`);
    }
  }

  get workerCount(): number {
    return this.slots.length;
  }

  runRender(payload: RenderOptions, signal?: AbortSignal): Promise<{ width: number; height: number; buffer?: Buffer }> {
    return this.enqueue({ kind: 'render', payload }, signal) as Promise<{
      width: number;
      height: number;
      buffer?: Buffer;
    }>;
  }

  runLocalScore(
    payload: { inputPath: string; thresholds: LocalScoreThresholds; thresholdHash: string },
    signal?: AbortSignal,
  ): Promise<LocalScoreResult> {
    return this.enqueue({ kind: 'score', payload }, signal) as Promise<LocalScoreResult>;
  }

  runCameraMatch(inputPath: string, signal?: AbortSignal): Promise<CameraLook> {
    return this.enqueue({ kind: 'camera-match', payload: { inputPath } }, signal) as Promise<CameraLook>;
  }

  private enqueue(message: unknown, signal?: AbortSignal): Promise<unknown> {
    if (this.closed) return Promise.reject(new Error('图片工作线程池已关闭'));
    if (signal?.aborted) return Promise.reject(new Error('任务已取消'));
    const job: PoolJob = {
      id: this.nextId++,
      message,
      resolve: () => undefined,
      reject: () => undefined,
    };
    const { promise, resolve, reject } = Promise.withResolvers<unknown>();
    job.resolve = resolve;
    job.reject = reject;
    if (signal) {
      job.signal = signal;
      job.onAbort = () => {
        if (this.queue.includes(job)) {
          this.queue = this.queue.filter((item) => item !== job);
          job.reject(new Error('任务已取消'));
          return;
        }
        const slot = this.slots.find((item) => item.busy === job);
        if (slot) {
          // In-process sharp work cannot be cancelled cooperatively; terminate and replace the worker.
          slot.busy = null;
          job.reject(new Error('任务已取消'));
          this.replaceWorker(slot);
        }
      };
      signal.addEventListener('abort', job.onAbort, { once: true });
    }
    this.queue.push(job);
    this.dispatch();
    return promise;
  }

  private ensureSlot(): WorkerSlot | null {
    if (this.slots.length >= this.size) return null;
    const worker = new Worker(IMAGE_WORKER_PATH);
    const slot: WorkerSlot = { worker, busy: null };
    worker.on('message', (message: { id: number; ok: boolean; result?: unknown; error?: string }) => {
      const job = slot.busy;
      if (!job || job.id !== message.id) return;
      slot.busy = null;
      job.signal?.removeEventListener('abort', job.onAbort!);
      if (message.ok) job.resolve(message.result);
      else job.reject(new Error(message.error || '图片处理失败'));
      this.dispatch();
    });
    const onFailure = (error: Error) => {
      const job = slot.busy;
      slot.busy = null;
      if (job) {
        job.signal?.removeEventListener('abort', job.onAbort!);
        job.reject(error);
      }
      this.replaceWorker(slot);
      this.dispatch();
    };
    worker.on('error', onFailure);
    worker.on('exit', (code) => {
      if (code !== 0 && slot.busy) onFailure(new Error(`图片工作线程异常退出 (${code})`));
    });
    this.slots.push(slot);
    return slot;
  }

  private replaceWorker(slot: WorkerSlot): void {
    slot.worker.removeAllListeners();
    void slot.worker.terminate();
    this.slots = this.slots.filter((item) => item !== slot);
  }

  private dispatch(): void {
    if (this.closed) return;
    while (this.queue.length > 0) {
      let slot = this.slots.find((item) => !item.busy);
      if (!slot) {
        slot = this.ensureSlot() || undefined;
        if (!slot) return;
      }
      const job = this.queue.shift()!;
      slot.busy = job;
      slot.worker.postMessage({ id: job.id, ...(job.message as Record<string, unknown>) });
    }
  }

  async close(): Promise<void> {
    this.closed = true;
    for (const job of this.queue) job.reject(new Error('工作线程池已关闭'));
    this.queue = [];
    await Promise.all(this.slots.map((slot) => slot.worker.terminate()));
    this.slots = [];
  }
}
