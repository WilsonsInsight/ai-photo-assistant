import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import { createFixtures, removeFixtures, type Fixtures } from './helpers/fixtures';
import { jsonFetch, post, startTestApp, type TestApp } from './helpers/app';
import { taskProvider } from './helpers/ai';
import { FakeProvider, fakeResult } from './helpers/app';
import type { Job } from '../src/domain/types';
import { providerSecretName } from '../src/services/secrets';

let fixtures: Fixtures;
const apps: TestApp[] = [];

beforeAll(async () => {
  fixtures = await createFixtures();
});

afterEach(async () => {
  while (apps.length) await apps.pop()!.close();
});

afterAll(() => removeFixtures(fixtures));

async function setup(provider: FakeProvider): Promise<{ app: TestApp; photoIds: string[] }> {
  const app = await startTestApp({ provider });
  apps.push(app);
  await app.ctx.secrets.set(providerSecretName('doubao'), 'test-key');
  app.ctx.settings.update({ ai: { providers: { doubao: { model: 'mock-vision-model' } } } });
  const report = await app.ctx.imports.importDirectory({ directory: fixtures.dir });
  return { app, photoIds: report.photos.slice(0, 4) };
}

describe('AI batch jobs', () => {
  it('requires confirmation for batches, shows provider/model, and records per-photo errors', async () => {
    const provider = taskProvider((request, index) => {
      if (index === 1) throw new Error('模拟单张 AI 失败');
      return null;
    });
    const { app, photoIds } = await setup(provider);

    const preflight = await jsonFetch<{ provider: string; model: string; photoCount: number }>(
      app.base,
      `/api/ai/preflight?count=${photoIds.length}`,
    );
    expect(preflight.status).toBe(200);
    expect(preflight.body.provider).toBe('doubao');
    expect(preflight.body.model).toBe('mock-vision-model');
    expect(preflight.body.photoCount).toBe(photoIds.length);

    const unconfirmed = await post<{ requiresConfirmation: boolean; photoCount: number; provider: string; model: string }>(
      app.base,
      '/api/jobs/ai-score',
      { photoIds },
    );
    expect(unconfirmed.status).toBe(428);
    expect(unconfirmed.body.requiresConfirmation).toBe(true);
    expect(unconfirmed.body.photoCount).toBe(photoIds.length);
    expect(unconfirmed.body.provider).toBe('doubao');
    expect(unconfirmed.body.model).toBe('mock-vision-model');
    expect(provider.calls).toHaveLength(0);

    const started = await post<{ job: Job }>(app.base, '/api/jobs/ai-score', {
      photoIds,
      confirm: true,
    });
    expect(started.status).toBe(202);
    await app.ctx.jobs.wait(started.body.job.id);
    const job = app.ctx.jobs.get(started.body.job.id)!;
    expect(job.status).toBe('completed');
    expect(job.total).toBe(4);
    expect(job.completed).toBe(4);
    expect(job.succeeded).toBe(3);
    expect(job.failed).toBe(1);
    const failed = job.items.filter((item) => item.status === 'failed');
    expect(failed).toHaveLength(1);
    expect(failed[0].error).toContain('模拟单张 AI 失败');
    const successItems = job.items.filter((item) => item.status === 'success');
    for (const item of successItems) {
      const result = item.result as { score: number; usage: { source: string } };
      expect(result.score).toBe(7);
      expect(result.usage.source).toBe('actual');
    }
    expect(app.ctx.db.prepare('SELECT COUNT(*) AS count FROM ai_scores').get()).toEqual({ count: 3 });
  });

  it('can cancel a running batch and never pretends refunded requests', async () => {
    const startedSignal = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const provider = new FakeProvider(async () => {
      startedSignal.resolve();
      await release.promise;
      return fakeResult({ score: 8, reason: 'delayed' });
    });
    const { app, photoIds } = await setup(provider);
    const started = await post<{ job: Job }>(app.base, '/api/jobs/ai-score', {
      photoIds,
      confirm: true,
    });
    await startedSignal.promise;
    const cancelled = await post<{ cancelled: boolean }>(app.base, `/api/jobs/${started.body.job.id}/cancel`, {});
    expect(cancelled.status).toBe(200);
    release.resolve();
    await app.ctx.jobs.wait(started.body.job.id);
    const job = app.ctx.jobs.get(started.body.job.id)!;
    expect(job.cancelled).toBe(true);
    expect(job.status).toBe('cancelled');
    expect(job.succeeded + job.failed).toBeLessThan(job.total);
    expect(job.items.some((item) => item.status === 'skipped' || item.status === 'cancelled')).toBe(true);
  });

  it('runs local scoring jobs without any AI provider calls', async () => {
    const provider = taskProvider();
    const { app, photoIds } = await setup(provider);
    const started = await post<{ job: Job }>(app.base, '/api/jobs/local-score', { photoIds });
    expect(started.status).toBe(202);
    await app.ctx.jobs.wait(started.body.job.id);
    const job = app.ctx.jobs.get(started.body.job.id)!;
    expect(job.status).toBe('completed');
    expect(job.succeeded).toBe(photoIds.length);
    expect(provider.calls).toHaveLength(0);
  });
});
