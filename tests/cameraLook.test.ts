import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildCameraLook, applyCameraLook, mergeLookParams } from '../src/image/cameraLook';
import { renderImage } from '../src/image/renderCore';
import { NEUTRAL_GRADING_PARAMS } from '../src/domain/types';

const fixture = path.resolve('tests/fixtures/raw/Canon-EOS-D60.CRW');

describe('camera appearance matching', () => {
  it('fits a 3x256 LUT from a real RAW and its embedded camera JPEG', async () => {
    expect(fs.existsSync(fixture)).toBe(true);
    const look = await buildCameraLook(fixture);
    expect(look.version).toBe('camera-lut-v1');
    expect(look.lut).toHaveLength(3);
    expect(look.lut.every((channel) => channel.length === 256)).toBe(true);
    expect(look.lut[0].some((value, index) => value !== index)).toBe(true);
    expect(look.cameraModel).toBeTruthy();
    expect(look.orientation).toBeGreaterThanOrEqual(1);
  });

  it('changes sensor pixels and applies named base looks', async () => {
    const data = Buffer.from([40, 90, 140, 200, 170, 120, 20, 30, 40, 250, 240, 230]);
    const look = {
      lut: [
        Array.from({ length: 256 }, (_, value) => Math.min(255, value + 10)),
        Array.from({ length: 256 }, (_, value) => Math.min(255, value + 5)),
        Array.from({ length: 256 }, (_, value) => Math.max(0, value - 8)),
      ] as [number[], number[], number[]],
      source: 'embedded-jpeg' as const,
      cameraModel: 'Test Camera',
      orientation: 1,
      version: 'camera-lut-v1' as const,
      createdAt: new Date().toISOString(),
    };
    const adjusted = applyCameraLook(data, look);
    expect(adjusted).not.toEqual(data);
    expect(adjusted[0]).toBe(50);
    expect(adjusted[1]).toBe(95);
    expect(adjusted[2]).toBe(132);

    const mono = mergeLookParams(NEUTRAL_GRADING_PARAMS, 'monochrome');
    expect(mono.saturation).toBe(-100);
    expect(mono.vibrance).toBe(-100);
    const portrait = mergeLookParams(NEUTRAL_GRADING_PARAMS, 'portrait');
    expect(portrait.contrast).toBeLessThan(0);
    expect(portrait.temperature).toBeGreaterThan(0);
  });

  it('renders the sensor with the calibration instead of returning the embedded JPEG', async () => {
    const neutral = await renderImage({
      inputPath: fixture,
      params: NEUTRAL_GRADING_PARAMS,
      maxEdge: 420,
      format: 'jpeg',
      quality: 80,
    });
    const look = await buildCameraLook(fixture);
    const matched = await renderImage({
      inputPath: fixture,
      params: NEUTRAL_GRADING_PARAMS,
      maxEdge: 420,
      format: 'jpeg',
      quality: 80,
      cameraLook: look,
    });
    expect(matched.width).toBe(neutral.width);
    expect(matched.height).toBe(neutral.height);
    expect(matched.buffer.equals(neutral.buffer)).toBe(false);
    expect(matched.buffer.length).toBeGreaterThan(1000);
  });
});
