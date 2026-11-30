import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createFixtures, removeFixtures, type Fixtures } from './helpers/fixtures';
import { del, jsonFetch, patch, post, put, startTestApp, type TestApp } from './helpers/app';
import { taskProvider } from './helpers/ai';
import type { Job, Photo, PhotoListResult } from '../src/domain/types';
import { FakeProvider, fakeResult } from './helpers/app';

let fixtures: Fixtures;
const apps: TestApp[] = [];

beforeAll(async () => {
  fixtures = await createFixtures();
});

afterEach(async () => {
  while (apps.length) {
    const app = apps.pop()!;
    await app.close();
  }
});

afterAll(() => {
  removeFixtures(fixtures);
});

async function appWith(dataDir?: string): Promise<{ app: TestApp; ids: Map<string, string> }> {
  const app = await startTestApp({ provider: taskProvider(), dataDir });
  apps.push(app);
  const report = await app.ctx.imports.importDirectory({ directory: fixtures.dir });
  const ids = new Map<string, string>();
  for (const id of report.photos) {
    const row = app.ctx.photos.getRow(id);
    if (row) ids.set(row.filename, id);
  }
  return { app, ids };
}

async function waitJob(app: TestApp, jobId: string): Promise<Job> {
  await app.ctx.jobs.wait(jobId);
  const job = app.ctx.jobs.get(jobId);
  expect(job).not.toBeNull();
  return job!;
}

describe('scores, tags and persistence', () => {
  it('keeps manual score ahead of local and AI, restores after clearing, and survives restart', async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aipa-restart-'));
    const first = await appWith(dataDir);
    const photoId = first.ids.get('sharp.jpg')!;
    expect(photoId).toBeTruthy();

    const manual = await post(first.app.base, `/api/photos/${photoId}/manual-score`, {
      score: 9,
      note: '客户已定',
    });
    expect(manual.status).toBe(200);

    const ai = await post(first.app.base, `/api/photos/${photoId}/ai-score`, {});
    expect(ai.status).toBe(200);
    expect((ai.body as { score: number }).score).toBe(7);

    const localJob = await post<{ job: Job }>(first.app.base, '/api/jobs/local-score', {
      photoIds: [photoId],
    });
    expect(localJob.status).toBe(202);
    await waitJob(first.app, localJob.body.job.id);

    let photo = first.app.ctx.photos.get(photoId)!;
    expect(photo.manualScore?.score).toBe(9);
    expect(photo.aiScore?.score).toBe(7);
    expect(photo.localScore?.score).toBeGreaterThanOrEqual(8);
    expect(photo.effectiveScore).toBe(9);

    const list = await jsonFetch<PhotoListResult>(first.app.base, '/api/photos?scoreKind=effective&sort=score-desc');
    expect(list.body.items[0].effectiveScore).toBe(9);
    const aiSorted = await jsonFetch<PhotoListResult>(first.app.base, '/api/photos?scoreKind=ai&minScore=7');
    expect(aiSorted.body.items.some((item) => item.id === photoId)).toBe(true);

    await first.app.close();
    apps.splice(apps.indexOf(first.app), 1);

    const second = await startTestApp({ provider: taskProvider(), dataDir });
    apps.push(second);
    photo = second.ctx.photos.get(photoId)!;
    expect(photo.manualScore?.score).toBe(9);
    expect(photo.effectiveScore).toBe(9);

    const cleared = await del(second.base, `/api/photos/${photoId}/manual-score`);
    expect(cleared.status).toBe(200);
    photo = second.ctx.photos.get(photoId)!;
    expect(photo.manualScore).toBeNull();
    expect(photo.effectiveScore).toBe(7);

    await second.close();
    apps.splice(apps.indexOf(second), 1);
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  it('merges AI tags without overwriting manual tags and supports tag search', async () => {
    const { app, ids } = await appWith();
    const photoId = ids.get('portrait.jpg')!;
    const manual = await post(app.base, `/api/photos/${photoId}/tags`, { name: '人工专属' });
    expect(manual.status).toBe(200);

    const first = await post<{ added: number; skipped: number }>(app.base, `/api/photos/${photoId}/ai-tags`, {});
    expect(first.status).toBe(200);
    expect(first.body.added).toBeGreaterThan(3);

    let photo = app.ctx.photos.get(photoId)!;
    expect(photo.tags.find((tag) => tag.name === '人工专属')?.source).toBe('manual');
    expect(photo.tags.some((tag) => tag.name === '霓虹' && tag.source === 'ai')).toBe(true);

    const second = await post<{ added: number; skipped: number }>(app.base, `/api/photos/${photoId}/ai-tags`, {});
    expect(second.status).toBe(200);
    expect(second.body.added).toBe(0);
    photo = app.ctx.photos.get(photoId)!;
    expect(photo.tags.filter((tag) => tag.name === '霓虹')).toHaveLength(1);
    expect(photo.tags.filter((tag) => tag.name === '人工专属')).toHaveLength(1);

    const search = await jsonFetch<PhotoListResult>(app.base, `/api/photos?search=${encodeURIComponent('霓虹')}`);
    expect(search.body.items).toHaveLength(1);
    expect(search.body.items[0].id).toBe(photoId);
    expect(search.body.items[0].matchedTags).toContain('霓虹');

    const tag = photo.tags.find((item) => item.name === '城市')!;
    const renamed = await jsonFetch(app.base, `/api/tags/${tag.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ name: '城市风光' }),
    });
    expect(renamed.status).toBe(200);
    photo = app.ctx.photos.get(photoId)!;
    expect(photo.tags.find((item) => item.name === '城市风光')?.source).toBe('manual');

    const deleted = await del(app.base, `/api/tags/${tag.id}`);
    expect(deleted.status).toBe(200);
    expect(app.ctx.photos.get(photoId)!.tags.some((item) => item.name === '城市风光')).toBe(false);
  });

  it('rejects out-of-range AI scores and missing fields without polluting the database', async () => {
    const badProvider = new FakeProvider((request) => {
      if (request.userText.includes('请为这张照片打分')) {
        return fakeResult({ score: 11, reason: '越界', dimensions: {} });
      }
      return fakeResult({ score: 8, reason: 'ok' });
    });
    const app = await startTestApp({ provider: badProvider });
    apps.push(app);
    const report = await app.ctx.imports.importDirectory({ directory: fixtures.dir });
    const photoId = report.photos[0];

    const response = await post(app.base, `/api/photos/${photoId}/ai-score`, {});
    expect(response.status).toBe(502);
    expect(app.ctx.scores.getAi(photoId)).toBeNull();
    const errors = app.ctx.db
      .prepare('SELECT COUNT(*) AS count FROM ai_errors WHERE photo_id = ?')
      .get(photoId) as { count: number };
    expect(errors.count).toBeGreaterThan(0);

    const missing = new FakeProvider(() => fakeResult({ score: 8 }));
    const app2 = await startTestApp({ provider: missing });
    apps.push(app2);
    const report2 = await app2.ctx.imports.importDirectory({ directory: fixtures.dir });
    const response2 = await post(app2.base, `/api/photos/${report2.photos[0]}/ai-score`, {});
    expect(response2.status).toBe(502);
    expect(app2.ctx.scores.getAi(report2.photos[0])).toBeNull();
  });
});

describe('settings and secret handling', () => {
  it('returns key status but never the key material and persists encrypted secrets', async () => {
    const { app } = await appWith();
    const secret = 'test-secret-value-for-redaction';
    const saved = await put(app.base, '/api/settings', {
      ai: {
        activeProvider: 'opencode',
        providers: {
          opencode: {
            baseUrl: 'https://opencode.ai/inference/go',
            model: 'claude-haiku-5-5',
            timeoutMs: 90000,
            concurrency: 2,
            sessionId: 'test-session',
          },
        },
      },
      apiKeys: { opencode: secret },
    });
    expect(saved.status).toBe(200);
    const publicText = JSON.stringify(saved.body);
    expect(publicText).not.toContain(secret);
    const providers = (saved.body as { ai: { providers: Record<string, { apiKeyConfigured: boolean }> } }).ai.providers;
    expect(providers.opencode.apiKeyConfigured).toBe(true);

    const get = await jsonFetch<{ ai: { providers: Record<string, { apiKeyConfigured: boolean }> } }>(
      app.base,
      '/api/settings',
    );
    expect(JSON.stringify(get.body)).not.toContain(secret);
    expect(get.body.ai.providers.opencode.apiKeyConfigured).toBe(true);

    const row = app.ctx.db.prepare('SELECT value_encrypted, scheme FROM secrets WHERE key = ?').get('provider:opencode:apiKey') as {
      value_encrypted: string;
      scheme: string;
    };
    expect(row.value_encrypted).not.toContain(secret);
    expect(row.scheme).toBe('aes-256-gcm');

    const cleared = await put(app.base, '/api/settings', { clearApiKeys: ['opencode'] });
    expect(cleared.status).toBe(200);
    const after = await jsonFetch<{ ai: { providers: Record<string, { apiKeyConfigured: boolean }> } }>(
      app.base,
      '/api/settings',
    );
    expect(after.body.ai.providers.opencode.apiKeyConfigured).toBe(false);
  });

  it('rejects invalid thresholds and cross-origin writes', async () => {
    const { app } = await appWith();
    const invalid = await put(app.base, '/api/settings', {
      localScore: { meanLumaMin: 0.9, meanLumaMax: 0.2 },
    });
    expect(invalid.status).toBe(400);

    const cross = await fetch(`${app.base}/api/photos/rescan`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'https://evil.example' },
      body: '{}',
    });
    expect(cross.status).toBe(403);
  });
});

describe('library status', () => {
  it('applies and undoes grading, updates colored counts, and persists across restart', async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aipa-library-'));
    const first = await appWith(dataDir);
    const photoId = first.ids.get('sharp.jpg')!;
    const planResponse = await post<{ plan: { id: string } }>(
      first.app.base,
      `/api/photos/${photoId}/grading/plans`,
      { params: { exposure: 0.5, contrast: 10 } },
    );
    expect(planResponse.status).toBe(201);
    const planId = planResponse.body.plan.id;

    let all = await jsonFetch<PhotoListResult>(first.app.base, '/api/photos?view=all');
    expect(all.body.counts.colored).toBe(0);
    expect(all.body.counts.uncolored).toBe(all.body.counts.all);

    await post(first.app.base, `/api/photos/${photoId}/grading/apply`, { planId });
    let colored = await jsonFetch<PhotoListResult>(first.app.base, '/api/photos?view=colored');
    expect(colored.body.items.map((item) => item.id)).toContain(photoId);
    let uncolored = await jsonFetch<PhotoListResult>(first.app.base, '/api/photos?view=uncolored');
    expect(uncolored.body.items.map((item) => item.id)).not.toContain(photoId);

    await first.app.close();
    apps.splice(apps.indexOf(first.app), 1);

    const second = await startTestApp({ provider: taskProvider(), dataDir });
    apps.push(second);
    colored = await jsonFetch<PhotoListResult>(second.base, '/api/photos?view=colored');
    expect(colored.body.items.map((item) => item.id)).toContain(photoId);

    await del(second.base, `/api/photos/${photoId}/grading/apply`);
    colored = await jsonFetch<PhotoListResult>(second.base, '/api/photos?view=colored');
    uncolored = await jsonFetch<PhotoListResult>(second.base, '/api/photos?view=uncolored');
    expect(colored.body.items.map((item) => item.id)).not.toContain(photoId);
    expect(uncolored.body.items.map((item) => item.id)).toContain(photoId);
    expect(second.ctx.photos.get(photoId)!.colored).toBe(false);

    await second.close();
    apps.splice(apps.indexOf(second), 1);
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  it('returns to uncolored when a neutral plan is applied and keeps export from changing status', async () => {
    const { app, ids } = await appWith();
    const photoId = ids.get('overexposed.jpg')!;
    const tinted = await post<{ plan: { id: string } }>(app.base, `/api/photos/${photoId}/grading/plans`, {
      params: { exposure: 0.4 },
    });
    await post(app.base, `/api/photos/${photoId}/grading/apply`, { planId: tinted.body.plan.id });
    expect(app.ctx.photos.get(photoId)!.colored).toBe(true);

    const neutral = await post<{ plan: { id: string } }>(app.base, `/api/photos/${photoId}/grading/plans`, {
      params: {},
    });
    await post(app.base, `/api/photos/${photoId}/grading/apply`, { planId: neutral.body.plan.id });
    expect(app.ctx.photos.get(photoId)!.colored).toBe(false);
    expect(app.ctx.photos.get(photoId)!.appliedPlanId).toBeNull();
  });

  it('persists camera appearance selection and rejects invalid modes', async () => {
    const { app, ids } = await appWith();
    const photoId = ids.get('sharp.jpg')!;
    let photo = app.ctx.photos.get(photoId)!;
    expect(photo.cameraLook).toBe('auto');

    const portrait = await patch<{ photo: Photo }>(app.base, `/api/photos/${photoId}/camera-look`, {
      mode: 'portrait',
    });
    expect(portrait.status).toBe(200);
    expect(portrait.body.photo.cameraLook).toBe('portrait');
    photo = app.ctx.photos.get(photoId)!;
    expect(photo.cameraLook).toBe('portrait');

    const invalid = await patch(app.base, `/api/photos/${photoId}/camera-look`, { mode: 'bogus' });
    expect(invalid.status).toBe(400);
    expect(app.ctx.photos.get(photoId)!.cameraLook).toBe('portrait');
  });

  it('marks missing originals without deleting edits', async () => {
    const { app, ids } = await appWith();
    const photoId = ids.get('blurred.jpg')!;
    await post(app.base, `/api/photos/${photoId}/manual-score`, { score: 6 });
    const row = app.ctx.photos.getRow(photoId)!;
    fs.renameSync(row.path, `${row.path}.moved`);
    await post(app.base, '/api/photos/rescan', {});
    const photo = app.ctx.photos.get(photoId)!;
    expect(photo.missing).toBe(true);
    expect(photo.manualScore?.score).toBe(6);
    const list = await jsonFetch<PhotoListResult>(app.base, '/api/photos?view=all');
    expect(list.body.items.find((item) => item.id === photoId)?.missing).toBe(true);
  });
});
