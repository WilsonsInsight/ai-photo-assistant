import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createFixtures, removeFixtures, type Fixtures } from './helpers/fixtures';
import { startTestApp } from './helpers/app';
import { taskProvider } from './helpers/ai';
import { aiCacheKey } from '../src/ai/cache';
import { canonicalJson, sha256String } from '../src/util/hash';
import { AI_PROMPT_VERSION } from '../src/domain/types';

let fixtures: Fixtures;

beforeAll(async () => {
  fixtures = await createFixtures();
});

afterAll(() => {
  removeFixtures(fixtures);
});

describe('AI cache and caption state', () => {
  it('reuses identical AI score requests but invalidates them when tags change', async () => {
    const provider = taskProvider();
    const app = await startTestApp({ provider });
    try {
      const report = await app.ctx.imports.importDirectory({ directory: fixtures.dir });
      const photoId = report.photos[0];
      const first = await app.ctx.ai.aiScore(photoId);
      expect(first.cached).toBe(false);
      const callsAfterFirst = provider.count('请为这张照片打分');
      const second = await app.ctx.ai.aiScore(photoId);
      expect(second.cached).toBe(true);
      expect(provider.count('请为这张照片打分')).toBe(callsAfterFirst);

      await app.ctx.tags.add(photoId, '新增标签', 'manual');
      const third = await app.ctx.ai.aiScore(photoId);
      expect(third.cached).toBe(false);
      expect(provider.count('请为这张照片打分')).toBe(callsAfterFirst + 1);
    } finally {
      await app.close();
    }
  });

  it('resets the edited flag when a caption is regenerated', async () => {
    const app = await startTestApp({ provider: taskProvider() });
    try {
      const outputDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aipa-caption-'));
      const batchId = app.ctx.exports.create({
        kind: 'grading',
        outputDir,
        format: 'jpeg',
        quality: 90,
        total: 1,
      });
      app.ctx.exports.createCaption(batchId);
      app.ctx.exports.editCaption(batchId, '人工修改');
      expect(app.ctx.exports.getCaption(batchId)?.edited).toBe(true);
      app.ctx.exports.setCaptionReady({
        exportId: batchId,
        text: '夜色正好',
        provider: 'mock',
        model: 'mock',
        usage: null,
      });
      const caption = app.ctx.exports.getCaption(batchId)!;
      expect(caption.edited).toBe(false);
      expect(caption.text).toBe('夜色正好');
      fs.rmSync(outputDir, { recursive: true, force: true });
    } finally {
      await app.close();
    }
  });

  it('builds cache keys from task, model, content and parameters', () => {
    const base = { task: 'score', model: 'm', contentHash: 'h', paramsHash: 'p', promptVersion: AI_PROMPT_VERSION };
    const a = aiCacheKey(base);
    const b = aiCacheKey({ ...base, contentHash: 'h2' });
    const c = aiCacheKey({ ...base, paramsHash: 'p2' });
    const d = aiCacheKey({ ...base, task: 'tags' });
    expect(new Set([a, b, c, d]).size).toBe(4);
    expect(a).toBe(sha256String(canonicalJson(base)));
  });
});
