import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createFixtures, removeFixtures, type Fixtures } from './helpers/fixtures';
import { startTestApp, type TestApp } from './helpers/app';
import { taskProvider } from './helpers/ai';
import { fakeResult } from './helpers/app';
import { normalizeAiStyleParams } from '../src/ai/schemas';

let fixtures: Fixtures;

beforeAll(async () => {
  fixtures = await createFixtures();
});

afterAll(() => removeFixtures(fixtures));

describe('style parameter normalization', () => {
  it('maps Chinese Lightroom keys and reports unsupported texture/vignette fields', () => {
    const { params, warnings } = normalizeAiStyleParams({
      曝光: '+0.4',
      对比度: '20',
      高光: -30,
      阴影: 15,
      白色色阶: 5,
      黑色色阶: -5,
      色温: 25,
      色调: -10,
      自然饱和度: 30,
      饱和度: -5,
      纹理: 12,
      清晰度: 8,
      去朦胧: 10,
      晕影: -20,
      未知操作: 1,
    });
    expect(params.exposure).toBeCloseTo(0.4);
    expect(params.contrast).toBe(20);
    expect(params.highlights).toBe(-30);
    expect(params.whites).toBe(5);
    expect(params.blacks).toBe(-5);
    expect(params.temperature).toBe(25);
    expect(params.tint).toBe(-10);
    expect(params.vibrance).toBe(30);
    expect(params.saturation).toBe(-5);
    expect(params.clarity).toBe(8);
    expect(params.dehaze).toBe(10);
    expect(warnings.some((text) => text.includes('纹理') && text.includes('清晰度已单独提供'))).toBe(true);
    expect(warnings.some((text) => text.includes('晕影') && text.includes('未应用'))).toBe(true);
    expect(warnings.some((text) => text.includes('未知操作'))).toBe(true);
  });

  it('uses texture as an explicit clarity approximation when clarity is absent', () => {
    const { params, warnings } = normalizeAiStyleParams({ 纹理: 22, 曝光: 0.2 });
    expect(params.clarity).toBe(22);
    expect(warnings.some((text) => text.includes('近似执行'))).toBe(true);
  });

  it('clamps out-of-range values with warnings instead of silently applying them', () => {
    const { params, warnings } = normalizeAiStyleParams({ exposure: 99, sharpness: -5 });
    expect(params.exposure).toBe(2);
    expect(params.sharpness).toBe(0);
    expect(warnings.filter((text) => text.includes('夹到')).length).toBe(2);
  });
});

describe('AI style recommendation integration', () => {
  it('accepts the Chinese-key response that previously failed schema validation', async () => {
    const provider = taskProvider((request) => {
      if (!request.userText.includes('推荐 1-3 个相近的摄影师或摄影风格')) return null;
      return fakeResult({
        theme: '秋日城市街景',
        certainty: '0.76',
        recommendations: [
          {
            photographer: '风格 A',
            style: '暖调街拍',
            reason: '画面暖色与街道层次接近。',
            params: {
              曝光: '+0.35',
              对比度: '18',
              高光: -25,
              阴影: 20,
              白色色阶: 4,
              黑色色阶: -6,
              色温: 20,
              色调: -4,
              自然饱和度: 18,
              饱和度: -3,
              清晰度: 10,
              去朦胧: 8,
              锐化: 25,
              降噪: 12,
              纹理: 15,
              晕影: -10,
            },
          },
        ],
      });
    });
    const app: TestApp = await startTestApp({ provider });
    try {
      const report = await app.ctx.imports.importDirectory({ directory: fixtures.dir });
      const photoId = report.photos.find((id) => app.ctx.photos.getRow(id)?.filename === 'sharp.jpg')!;
      const result = await app.ctx.ai.aiStyle(photoId);
      expect(result.certainty).toBeCloseTo(0.76);
      expect(result.recommendations).toHaveLength(1);
      const params = result.recommendations[0].params;
      expect(params.exposure).toBeCloseTo(0.35);
      expect(params.contrast).toBe(18);
      expect(params.highlights).toBe(-25);
      expect(params.clarity).toBe(10);
      expect(params.sharpness).toBe(25);
      expect(result.recommendations[0].warnings?.some((text) => text.includes('晕影'))).toBe(true);
      expect(result.recommendations[0].warnings?.some((text) => text.includes('纹理'))).toBe(true);

      const plan = app.ctx.ai.applyStyleResult({ resultId: result.id, index: 0, apply: true });
      expect(plan.source).toBe('style');
      expect(plan.params.exposure).toBeCloseTo(0.35);
      expect(app.ctx.photos.get(photoId)!.colored).toBe(true);
    } finally {
      await app.close();
    }
  });
});
