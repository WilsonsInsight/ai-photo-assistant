import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { createFixtures, removeFixtures, type Fixtures } from './helpers/fixtures';
import { startTestApp, type TestApp } from './helpers/app';
import { taskProvider } from './helpers/ai';
import { renderImage, decodeOriented } from '../src/image/renderCore';
import { NEUTRAL_GRADING_PARAMS, type GradingParams } from '../src/domain/types';
import { buildXmp, installXmpPreset } from '../src/grading/xmp';
import { sha256FileSync } from '../src/util/hash';

let fixtures: Fixtures;
const apps: TestApp[] = [];
const tempDirs: string[] = [];

beforeAll(async () => {
  fixtures = await createFixtures();
});

afterEach(async () => {
  while (apps.length) await apps.pop()!.close();
  while (tempDirs.length) fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

afterAll(() => {
  removeFixtures(fixtures);
});

function tempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

async function decoded(filePath: string): Promise<{ data: Buffer; width: number; height: number }> {
  const { data, info } = await sharp(filePath).removeAlpha().toColourspace('srgb').raw().toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height };
}

async function bufferDecoded(buffer: Buffer): Promise<{ data: Buffer; width: number; height: number }> {
  const { data, info } = await sharp(buffer).removeAlpha().toColourspace('srgb').raw().toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height };
}

function rms(a: Buffer, b: Buffer): number {
  expect(a.length).toBe(b.length);
  let sum = 0;
  for (let i = 0; i < a.length; i += 1) {
    const diff = a[i] - b[i];
    sum += diff * diff;
  }
  return Math.sqrt(sum / a.length);
}

async function importAll(app: TestApp): Promise<Map<string, string>> {
  const report = await app.ctx.imports.importDirectory({ directory: fixtures.dir });
  const map = new Map<string, string>();
  for (const id of report.photos) {
    const row = app.ctx.photos.getRow(id);
    if (row) map.set(row.filename, id);
  }
  return map;
}

describe('render pipeline and XMP', () => {
  it('changes pixels for grading parameters and produces a different file from the source', async () => {
    const params: GradingParams = {
      ...NEUTRAL_GRADING_PARAMS,
      exposure: 0.9,
      contrast: 30,
      temperature: 45,
      vibrance: 35,
      clarity: 20,
      sharpness: 25,
    };
    const neutral = await renderImage({
      inputPath: fixtures.sharp,
      params: NEUTRAL_GRADING_PARAMS,
      format: 'jpeg',
      quality: 92,
    });
    const graded = await renderImage({
      inputPath: fixtures.sharp,
      params,
      format: 'jpeg',
      quality: 92,
    });
    expect(graded.buffer.equals(neutral.buffer)).toBe(false);
    const a = await bufferDecoded(neutral.buffer);
    const b = await bufferDecoded(graded.buffer);
    const mean = (data: Buffer) => data.reduce((sum, value) => sum + value, 0) / data.length;
    expect(mean(b.data)).toBeGreaterThan(mean(a.data) + 10);
  });

  it('writes non-default parameters into XMP and verifies the installed file', async () => {
    const params: GradingParams = {
      ...NEUTRAL_GRADING_PARAMS,
      exposure: 0.75,
      contrast: 22,
      highlights: -30,
      shadows: 18,
      temperature: 40,
      tint: 12,
      vibrance: 20,
      saturation: -5,
      clarity: 15,
      dehaze: 8,
      sharpness: 30,
      noiseReduction: 20,
    };
    const xml = buildXmp(params, '测试预设');
    expect(xml).toContain('crs:PresetType="Normal"');
    expect(xml).toMatch(/crs:UUID="[0-9A-F]{32}"/);
    expect(xml).toContain('crs:ProcessVersion="15.4"');
    expect(xml).toContain('crs:HasSettings="True"');
    expect(xml).toContain('crs:Exposure2012="0.75"');
    expect(xml).toContain('crs:Contrast2012="22"');
    expect(xml).toContain('crs:Temperature="8700"');
    expect(xml).toContain('crs:Tint="18"');
    expect(xml).toContain('crs:Sharpness="45"');
    expect(xml).not.toContain('crs:Vibrance="0"');

    const dir = tempDir('aipa-xmp-');
    const app = await startTestApp({ provider: taskProvider() });
    apps.push(app);
    const ids = await importAll(app);
    const plan = app.ctx.grading.createPlan({
      photoId: ids.get('sharp.jpg')!,
      params,
      source: 'manual',
      styleName: '测试风格',
    });
    const result = await installXmpPreset({
      plan,
      photoFilename: 'sharp.jpg',
      presetDir: dir,
      lightroomVersion: 'Lightroom Classic 14.3',
    });
    expect(result.status).toBe('installed_file_verified');
    expect(result.verified).toBe(true);
    expect(fs.existsSync(result.path)).toBe(true);
    const readBack = fs.readFileSync(result.path, 'utf8');
    expect(readBack).toContain('crs:Exposure2012="0.75"');
    await expect(
      installXmpPreset({
        plan,
        photoFilename: 'sharp.jpg',
        presetDir: dir,
        lightroomVersion: '',
      }),
    ).rejects.toThrow('Lightroom 版本');
  });
});

describe('crop correctness', () => {
  it('crops landscape, portrait and EXIF-rotated images with normalized coordinates', async () => {
    const landscape = await decodeOriented(fixtures.cropSource);
    expect([landscape.width, landscape.height]).toEqual([1200, 800]);
    const outputDir = tempDir('aipa-crop-');
    const landscapeOut = path.join(outputDir, 'landscape.png');
    await renderImage({
      inputPath: fixtures.cropSource,
      params: NEUTRAL_GRADING_PARAMS,
      crop: { x: 0.5, y: 0, width: 0.5, height: 1 },
      format: 'png',
      quality: 100,
      outputPath: landscapeOut,
    });
    const cropped = await decoded(landscapeOut);
    expect([cropped.width, cropped.height]).toEqual([600, 800]);
    const channelMean = (data: Buffer, channel: number) => {
      let sum = 0;
      for (let i = channel; i < data.length; i += 3) sum += data[i];
      return sum / (data.length / 3);
    };
    expect(channelMean(cropped.data, 2)).toBeGreaterThan(channelMean(cropped.data, 0) + 80);

    const portrait = await decodeOriented(fixtures.cropSource);
    const portraitOut = path.join(outputDir, 'portrait-half.png');
    await renderImage({
      inputPath: fixtures.cropSource,
      params: NEUTRAL_GRADING_PARAMS,
      crop: { x: 0, y: 0, width: 0.5, height: 1 },
      format: 'png',
      quality: 100,
      outputPath: portraitOut,
    });
    const left = await decoded(portraitOut);
    expect([left.width, left.height]).toEqual([600, 800]);
    expect(channelMean(left.data, 0)).toBeGreaterThan(channelMean(left.data, 2) + 80);

    const oriented = await decodeOriented(fixtures.cropOriented);
    expect([oriented.width, oriented.height]).toEqual([800, 1200]);
    const orientedOut = path.join(outputDir, 'oriented.png');
    await renderImage({
      inputPath: fixtures.cropOriented,
      params: NEUTRAL_GRADING_PARAMS,
      crop: { x: 0, y: 0, width: 1, height: 0.5 },
      format: 'png',
      quality: 100,
      outputPath: orientedOut,
    });
    const orientedCropped = await decoded(orientedOut);
    expect([orientedCropped.width, orientedCropped.height]).toEqual([800, 600]);
    expect(channelMean(orientedCropped.data, 0)).toBeGreaterThan(channelMean(orientedCropped.data, 2) + 80);
  });

  it('uses the same normalized crop for preview and full-resolution export', async () => {
    const crop = { x: 0.5, y: 0, width: 0.5, height: 1 };
    const preview = await renderImage({
      inputPath: fixtures.cropSource,
      params: NEUTRAL_GRADING_PARAMS,
      crop,
      maxEdge: 600,
      format: 'jpeg',
      quality: 90,
    });
    const full = await renderImage({
      inputPath: fixtures.cropSource,
      params: NEUTRAL_GRADING_PARAMS,
      crop,
      format: 'jpeg',
      quality: 92,
    });
    expect([preview.width, preview.height]).toEqual([300, 400]);
    expect([full.width, full.height]).toEqual([600, 800]);
    expect(preview.width / preview.height).toBeCloseTo(full.width / full.height, 5);
    const p = await bufferDecoded(preview.buffer);
    const f = await bufferDecoded(full.buffer);
    const channelMean = (data: Buffer, channel: number) => {
      let sum = 0;
      for (let i = channel; i < data.length; i += 3) sum += data[i];
      return sum / (data.length / 3);
    };
    expect(channelMean(p.data, 2)).toBeGreaterThan(channelMean(p.data, 0) + 80);
    expect(channelMean(f.data, 2)).toBeGreaterThan(channelMean(f.data, 0) + 80);
  });
});

describe('exports, captions and combined pipeline', () => {
  it('exports grading+crop once, preserves the original, and generates exactly one caption per batch', async () => {
    const app = await startTestApp({ provider: taskProvider() });
    apps.push(app);
    const ids = await importAll(app);
    const photoId = ids.get('sharp.jpg')!;
    const row = app.ctx.photos.getRow(photoId)!;
    const hashBefore = sha256FileSync(row.path);
    const params: GradingParams = {
      ...NEUTRAL_GRADING_PARAMS,
      exposure: 0.8,
      contrast: 20,
      temperature: 25,
      clarity: 10,
    };
    const plan = app.ctx.grading.createPlan({ photoId, params, source: 'manual' });
    app.ctx.grading.applyPlan(photoId, plan.id);
    const crop = app.ctx.grading.createCropPlan({
      photoId,
      x: 0.1,
      y: 0.1,
      width: 0.8,
      height: 0.8,
      aspect: '1:1',
      reason: '测试裁切',
      source: 'manual',
    });
    app.ctx.grading.applyCrop(photoId, crop.id);

    const outputDir = tempDir('aipa-export-');
    const started = app.ctx.exportService.start({
      photoIds: [photoId],
      kind: 'combined',
      outputDir,
      format: 'jpeg',
      quality: 92,
    });
    await app.ctx.jobs.wait(started.job.id);
    const batch = app.ctx.exports.get(started.exportId)!;
    expect(batch.items).toHaveLength(1);
    expect(batch.items[0].status).toBe('success');
    expect(batch.items[0].outputPath).toBeTruthy();
    expect(fs.existsSync(batch.items[0].outputPath!)).toBe(true);
    expect(sha256FileSync(row.path)).toBe(hashBefore);

    const output = await decoded(batch.items[0].outputPath!);
    expect([output.width, output.height]).toEqual([960, 640]);
    expect(sha256FileSync(row.path)).toBe(hashBefore);

    const expected = await renderImage({
      inputPath: row.path,
      params,
      crop: { x: 0.1, y: 0.1, width: 0.8, height: 0.8 },
      format: 'jpeg',
      quality: 92,
    });
    const expectedPixels = await bufferDecoded(expected.buffer);
    expect(expectedPixels.width).toBe(output.width);
    expect(expectedPixels.height).toBe(output.height);
    expect(rms(expectedPixels.data, output.data)).toBeLessThan(2);

    expect(batch.caption?.status).toBe('ready');
    expect(batch.caption?.text).toBe('夜色正好');
    expect(app.provider.count('为这一组已导出的照片写一条朋友圈文案')).toBe(1);
    expect(batch.caption?.usage?.source).toBe('actual');
    expect(app.ctx.photos.get(photoId)!.colored).toBe(true);
  });

  it('keeps exported files when caption generation fails', async () => {
    const provider = taskProvider((request) => {
      if (request.userText.includes('为这一组已导出的照片写一条朋友圈文案')) {
        throw new Error('模拟文案服务失败');
      }
      return null;
    });
    const app = await startTestApp({ provider });
    apps.push(app);
    const ids = await importAll(app);
    const photoId = ids.get('portrait.jpg')!;
    const plan = app.ctx.grading.createPlan({
      photoId,
      params: { ...NEUTRAL_GRADING_PARAMS, exposure: 0.5 },
      source: 'manual',
    });
    app.ctx.grading.applyPlan(photoId, plan.id);
    const outputDir = tempDir('aipa-caption-fail-');
    const started = app.ctx.exportService.start({
      photoIds: [photoId],
      kind: 'grading',
      outputDir,
      format: 'jpeg',
      quality: 90,
    });
    await app.ctx.jobs.wait(started.job.id);
    const batch = app.ctx.exports.get(started.exportId)!;
    expect(batch.succeeded).toBe(1);
    expect(batch.items[0].status).toBe('success');
    expect(fs.existsSync(batch.items[0].outputPath!)).toBe(true);
    expect(batch.caption?.status).toBe('error');
    expect(batch.caption?.error).toContain('模拟文案服务失败');
  });

  it('marks missing plans as not ready and continues the rest of the batch', async () => {
    const app = await startTestApp({ provider: taskProvider() });
    apps.push(app);
    const ids = await importAll(app);
    const readyId = ids.get('sharp.jpg')!;
    const notReadyId = ids.get('portrait.jpg')!;
    const plan = app.ctx.grading.createPlan({
      photoId: readyId,
      params: { ...NEUTRAL_GRADING_PARAMS, exposure: 0.4 },
      source: 'manual',
    });
    app.ctx.grading.applyPlan(readyId, plan.id);
    const crop = app.ctx.grading.createCropPlan({
      photoId: readyId,
      x: 0,
      y: 0,
      width: 0.9,
      height: 0.9,
      aspect: '自定义',
      reason: '测试',
      source: 'manual',
    });
    app.ctx.grading.applyCrop(readyId, crop.id);
    const outputDir = tempDir('aipa-partial-');
    const started = app.ctx.exportService.start({
      photoIds: [readyId, notReadyId],
      kind: 'combined',
      outputDir,
      format: 'jpeg',
      quality: 88,
    });
    await app.ctx.jobs.wait(started.job.id);
    const batch = app.ctx.exports.get(started.exportId)!;
    expect(batch.succeeded).toBe(1);
    expect(batch.failed).toBe(1);
    const notReady = batch.items.find((item) => item.photoId === notReadyId)!;
    expect(notReady.status).toBe('not_ready');
    expect(notReady.error).toContain('调色方案');
    expect(batch.items.find((item) => item.photoId === readyId)?.status).toBe('success');
    expect(batch.caption?.status).toBe('ready');
  });

  it('reports per-photo failures for missing originals without losing successful exports', async () => {
    const app = await startTestApp({ provider: taskProvider() });
    apps.push(app);
    const ids = await importAll(app);
    const goodId = ids.get('sharp.jpg')!;
    const missingId = ids.get('blurred.jpg')!;
    for (const photoId of [goodId, missingId]) {
      const plan = app.ctx.grading.createPlan({
        photoId,
        params: { ...NEUTRAL_GRADING_PARAMS, exposure: 0.3 },
        source: 'manual',
      });
      app.ctx.grading.applyPlan(photoId, plan.id);
    }
    const missingRow = app.ctx.photos.getRow(missingId)!;
    fs.renameSync(missingRow.path, `${missingRow.path}.gone`);
    const outputDir = tempDir('aipa-missing-');
    const started = app.ctx.exportService.start({
      photoIds: [goodId, missingId],
      kind: 'grading',
      outputDir,
      format: 'jpeg',
      quality: 90,
    });
    await app.ctx.jobs.wait(started.job.id);
    const batch = app.ctx.exports.get(started.exportId)!;
    expect(batch.succeeded).toBe(1);
    const failedItem = batch.items.find((item) => item.photoId === missingId)!;
    expect(failedItem.status).toBe('failed');
    expect(failedItem.error).toContain('缺失');
    const job = app.ctx.jobs.get(started.job.id)!;
    expect(job.failed).toBe(1);
    expect(job.succeeded).toBe(1);
  });
});

describe('style recommendations', () => {
  it('turns AI grading output into an executable plan that changes rendering', async () => {
    const app = await startTestApp({ provider: taskProvider() });
    apps.push(app);
    const ids = await importAll(app);
    const photoId = ids.get('orientation6.jpg')!;
    const plan = await app.ctx.ai.aiGrading(photoId);
    expect(plan.source).toBe('ai');
    expect(plan.params.exposure).toBeCloseTo(0.6);
    expect(plan.usage?.source).toBe('actual');
    app.ctx.grading.applyPlan(photoId, plan.id);
    expect(app.ctx.photos.get(photoId)!.colored).toBe(true);
    const neutral = await renderImage({
      inputPath: app.ctx.photos.getRow(photoId)!.path,
      params: NEUTRAL_GRADING_PARAMS,
      maxEdge: 600,
      format: 'jpeg',
      quality: 90,
    });
    const graded = await renderImage({
      inputPath: app.ctx.photos.getRow(photoId)!.path,
      params: plan.params,
      maxEdge: 600,
      format: 'jpeg',
      quality: 90,
    });
    const a = await bufferDecoded(neutral.buffer);
    const b = await bufferDecoded(graded.buffer);
    expect(rms(a.data, b.data)).toBeGreaterThan(1);
  });

  it('saves and applies an executable style plan that changes rendering', async () => {
    const app = await startTestApp({ provider: taskProvider() });
    apps.push(app);
    const ids = await importAll(app);
    const photoId = ids.get('sharp.jpg')!;
    const result = await app.ctx.ai.aiStyle(photoId);
    expect(result.recommendations.length).toBeGreaterThan(0);
    expect(result.recommendations[0].params.exposure).toBeCloseTo(0.4);
    const plan = app.ctx.ai.applyStyleResult({ resultId: result.id, index: 0, apply: true });
    const photo = app.ctx.photos.get(photoId)!;
    expect(photo.colored).toBe(true);
    expect(photo.appliedPlan?.source).toBe('style');
    expect(photo.appliedPlan?.styleName).toContain('风格 A');

    const neutral = await renderImage({
      inputPath: photo.path,
      params: NEUTRAL_GRADING_PARAMS,
      maxEdge: 600,
      format: 'jpeg',
      quality: 90,
    });
    const styled = await renderImage({
      inputPath: photo.path,
      params: plan.params,
      maxEdge: 600,
      format: 'jpeg',
      quality: 90,
    });
    const a = await bufferDecoded(neutral.buffer);
    const b = await bufferDecoded(styled.buffer);
    expect(rms(a.data, b.data)).toBeGreaterThan(1);
  });
});
