import path from 'node:path';
import fs from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import sharp from 'sharp';
import { startTestApp, type TestApp } from './helpers/app';
import { taskProvider } from './helpers/ai';
import { decodeOriented, renderImage } from '../src/image/renderCore';
import { readRawMetadata, isRawPath, makeRawThumbnailBuffer } from '../src/image/rawDecode';
import { NEUTRAL_GRADING_PARAMS } from '../src/domain/types';
import { sha256FileSync } from '../src/util/hash';
import { thumbnailPath } from '../src/util/thumbs';

const fixture = path.resolve('tests/fixtures/raw/Canon-EOS-D60.CRW');
const apps: TestApp[] = [];

beforeAll(() => {
  if (!fs.existsSync(fixture)) {
    throw new Error(`RAW 测试图缺失: ${fixture}`);
  }
});

afterAll(async () => {
  while (apps.length) await apps.pop()!.close();
});

describe('RAW decoding', () => {
  it('detects RAW extensions and decodes real sensor data, not the embedded preview', async () => {
    expect(isRawPath('photo.NEF')).toBe(true);
    expect(isRawPath('photo.jpg')).toBe(false);
    const metadata = await readRawMetadata(fixture);
    expect(metadata.width).toBeGreaterThan(1500);
    expect(metadata.height).toBeGreaterThan(1000);
    expect(metadata.camera).toBeTruthy();

    const half = await decodeOriented(fixture, 1200);
    expect(half.width).toBeLessThanOrEqual(1200);
    expect(half.height).toBeLessThanOrEqual(1200);
    expect(half.width * half.height).toBeGreaterThan(500_000);
    expect(half.data.length).toBe(half.width * half.height * 3);

    const thumb = await makeRawThumbnailBuffer(fixture);
    expect(thumb).not.toBeNull();
    expect(thumb!.data.length).toBeGreaterThan(1000);
  });

  it('imports, thumbnails, scores and exports a RAW without modifying it', async () => {
    const app = await startTestApp({ provider: taskProvider() });
    apps.push(app);
    const report = await app.ctx.imports.importDirectory({ directory: path.dirname(fixture) });
    expect(report.failed).toHaveLength(0);
    const photoId = report.photos[0];
    const row = app.ctx.photos.getRow(photoId)!;
    expect(row.ext).toBe('.crw');
    expect(row.width).toBeGreaterThan(1500);
    expect(fs.existsSync(thumbnailPath(app.ctx.thumbsDir, photoId))).toBe(true);
    const hashBefore = sha256FileSync(row.path);

    const score = await app.ctx.localScoring.scoreOne(photoId);
    expect(score.score).toBeGreaterThanOrEqual(1);
    expect(score.score).toBeLessThanOrEqual(10);
    expect(app.provider.calls).toHaveLength(0);

    const plan = app.ctx.grading.createPlan({
      photoId,
      params: { ...NEUTRAL_GRADING_PARAMS, exposure: 0.5, contrast: 15 },
      source: 'manual',
    });
    app.ctx.grading.applyPlan(photoId, plan.id);
    const crop = app.ctx.grading.createCropPlan({
      photoId,
      x: 0.1,
      y: 0.1,
      width: 0.8,
      height: 0.8,
      aspect: '1:1',
      reason: 'RAW 测试裁切',
      source: 'manual',
    });
    app.ctx.grading.applyCrop(photoId, crop.id);
    const outputDir = fs.mkdtempSync(path.join(app.ctx.dataDir, 'raw-export-'));
    const started = app.ctx.exportService.start({
      photoIds: [photoId],
      kind: 'combined',
      outputDir,
      format: 'jpeg',
      quality: 90,
    });
    await app.ctx.jobs.wait(started.job.id);
    const batch = app.ctx.exports.get(started.exportId)!;
    expect(batch.items[0].status).toBe('success');
    const outputPath = batch.items[0].outputPath!;
    expect(fs.existsSync(outputPath)).toBe(true);
    const output = await sharp(outputPath).metadata();
    const cropWidth = Math.round(0.9 * row.width!) - Math.round(0.1 * row.width!);
    const cropHeight = Math.round(0.9 * row.height!) - Math.round(0.1 * row.height!);
    expect(output.width).toBe(cropWidth);
    expect(output.height).toBe(cropHeight);
    expect(sha256FileSync(row.path)).toBe(hashBefore);
    fs.rmSync(outputDir, { recursive: true, force: true });
  });

  it('applies a normalized crop to the oriented RAW frame', async () => {
    const metadata = await readRawMetadata(fixture);
    const result = await renderImage({
      inputPath: fixture,
      params: NEUTRAL_GRADING_PARAMS,
      crop: { x: 0.25, y: 0.25, width: 0.5, height: 0.5 },
      format: 'png',
      quality: 100,
    });
    expect(result.width).toBe(Math.round(metadata.width * 0.5));
    expect(result.height).toBe(Math.round(metadata.height * 0.5));
  });
});
