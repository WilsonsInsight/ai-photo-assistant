import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createFixtures, removeFixtures, type Fixtures } from './helpers/fixtures';
import { startTestApp, type TestApp } from './helpers/app';
import { decodeOriented } from '../src/image/renderCore';
import { scorePixels } from '../src/image/localScoreCore';
import { DEFAULT_LOCAL_THRESHOLDS } from '../src/domain/types';

let fixtures: Fixtures;
let app: TestApp;

beforeAll(async () => {
  fixtures = await createFixtures();
  app = await startTestApp();
});

afterAll(async () => {
  await app.close();
  removeFixtures(fixtures);
});

async function scoreFile(filePath: string, thresholds = DEFAULT_LOCAL_THRESHOLDS) {
  const image = await decodeOriented(filePath, thresholds.analysisMaxEdge);
  return scorePixels(image.data, image.width, image.height, thresholds, 'test-threshold');
}

describe('local technical score', () => {
  it('scores a sharp image above its blurred version', async () => {
    const sharp = await scoreFile(fixtures.sharp);
    const blurred = await scoreFile(fixtures.blurred);
    expect(sharp.score).toBeGreaterThan(blurred.score);
    expect(blurred.details.checks.find((check) => check.id === 'focus')?.passed).toBe(false);
    expect(blurred.details.checks.some((check) => check.message.includes('失焦') || check.message.includes('模糊'))).toBe(true);
  });

  it('deducts for severe overexposure and explains why', async () => {
    const sharp = await scoreFile(fixtures.sharp);
    const over = await scoreFile(fixtures.overexposed);
    expect(over.score).toBeLessThan(sharp.score);
    const highlight = over.details.checks.find((check) => check.id === 'highlight');
    expect(highlight?.passed).toBe(false);
    expect(highlight?.message).toContain('高光溢出');
    expect(over.details.checks.some((check) => check.id === 'exposure' && !check.passed)).toBe(true);
  });

  it('recomputes after threshold changes, without any AI calls', async () => {
    const imported = await app.ctx.imports.importDirectory({ directory: fixtures.dir });
    const photoId = imported.photos.find((id) => app.ctx.photos.getRow(id)?.filename === 'sharp.jpg')!;
    expect(photoId).toBeTruthy();
    const first = await app.ctx.localScoring.scoreOne(photoId);
    expect(first.score).toBeGreaterThanOrEqual(8);
    expect(app.provider.calls.length).toBe(0);

    const cached = await app.ctx.localScoring.scoreOne(photoId);
    expect(cached.createdAt).toBe(first.createdAt);

    app.ctx.settings.update({ localScore: { blurVarianceMin: 10000 } });
    const rescored = await app.ctx.localScoring.scoreOne(photoId);
    expect(rescored.createdAt).not.toBe(first.createdAt);
    expect(rescored.score).toBeLessThan(first.score);
    expect(rescored.details.thresholdHash).not.toBe(first.details.thresholdHash);
    expect(app.provider.calls.length).toBe(0);

    const photo = app.ctx.photos.get(photoId)!;
    expect(photo.localScore?.details.checks.find((check) => check.id === 'focus')?.passed).toBe(false);
    expect(photo.localScore?.stale).toBe(false);
  });

  it('marks local scores stale when the file content changes', async () => {
    const imported = await app.ctx.imports.importDirectory({ directory: fixtures.dir });
    const photoId = imported.photos.find((id) => app.ctx.photos.getRow(id)?.filename === 'portrait.jpg')!;
    app.ctx.settings.update({ localScore: { blurVarianceMin: 95 } });
    await app.ctx.localScoring.scoreOne(photoId);
    const original = app.ctx.photos.get(photoId)!;
    expect(original.localScore?.stale).toBe(false);

    const row = app.ctx.photos.getRow(photoId)!;
    app.ctx.db.prepare('UPDATE photos SET content_hash = ? WHERE id = ?').run('changed-content-hash', photoId);
    const refreshed = app.ctx.photos.get(photoId)!;
    expect(refreshed.localScore?.stale).toBe(true);
    expect(row.content_hash).not.toBe('changed-content-hash');
  });
});
