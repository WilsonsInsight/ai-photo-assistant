import sharp from 'sharp';
import {
  GRADING_PARAM_RANGES,
  type CameraLook,
  type CameraLookMode,
  type GradingParams,
} from '../domain/types';
import { decodeRawRgba, readEmbeddedPreview, readRawMetadata, applyOrientation } from './rawDecode';

const SAMPLE_EDGE = 512;
const LUT_SIZE = 256;

function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}

/**
 * Fits a per-photo camera-appearance LUT from the camera's in-camera JPEG preview and a
 * neutral sensor decode. The sensor stays the image source (full resolution/detail); only the
 * measured tone/colour mapping from the camera JPEG is applied. This is an empirical camera
 * match, not an embedded-preview passthrough.
 */
export async function buildCameraLook(inputPath: string): Promise<CameraLook> {
  const meta = await readRawMetadata(inputPath);
  const preview = await readEmbeddedPreview(inputPath);
  if (!preview) throw new Error('RAW 没有可用的机内 JPEG 预览，无法建立相机匹配');
  const frame = await decodeRawRgba(inputPath, { halfSize: true });
  const neutral = await sharp(frame.data, {
    raw: { width: frame.width, height: frame.height, channels: 4 },
  })
    .removeAlpha()
    .resize(SAMPLE_EDGE, SAMPLE_EDGE, { fit: 'cover' })
    .raw()
    .toBuffer();
  const camera = await applyOrientation(sharp(preview.data, { failOn: 'none' }), preview.orientation)
    .resize(SAMPLE_EDGE, SAMPLE_EDGE, { fit: 'cover' })
    .removeAlpha()
    .raw()
    .toBuffer();
  const pixels = SAMPLE_EDGE * SAMPLE_EDGE;
  if (neutral.length !== pixels * 3 || camera.length !== pixels * 3) {
    throw new Error('相机匹配样本尺寸异常');
  }

  const lut: [number[], number[], number[]] = [[], [], []];
  for (let channel = 0; channel < 3; channel += 1) {
    const neutralValues = new Uint8Array(pixels);
    const cameraValues = new Uint8Array(pixels);
    for (let i = 0; i < pixels; i += 1) {
      neutralValues[i] = neutral[i * 3 + channel];
      cameraValues[i] = camera[i * 3 + channel];
    }
    const sortedNeutral = Array.from(neutralValues).sort((a, b) => a - b);
    const sortedCamera = Array.from(cameraValues).sort((a, b) => a - b);
    const channelLut = new Array<number>(LUT_SIZE);
    for (let value = 0; value < LUT_SIZE; value += 1) {
      let low = 0;
      let high = pixels;
      while (low < high) {
        const mid = (low + high) >>> 1;
        if (sortedNeutral[mid] < value) low = mid + 1;
        else high = mid;
      }
      const rank = low / pixels;
      const index = Math.min(pixels - 1, Math.floor(rank * (pixels - 1)));
      channelLut[value] = sortedCamera[index];
    }
    for (let value = 1; value < LUT_SIZE; value += 1) {
      if (channelLut[value] < channelLut[value - 1]) channelLut[value] = channelLut[value - 1];
    }
    for (let pass = 0; pass < 2; pass += 1) {
      const copy = channelLut.slice();
      for (let value = 1; value < LUT_SIZE - 1; value += 1) {
        channelLut[value] = Math.round(
          (copy[value - 1] + copy[value] * 2 + copy[value + 1]) / 4,
        );
      }
    }
    lut[channel] = channelLut;
  }

  return {
    lut,
    source: 'embedded-jpeg',
    cameraModel: meta.cameraModel,
    orientation: meta.orientation,
    version: 'camera-lut-v1',
    createdAt: new Date().toISOString(),
  };
}

export function applyCameraLook(data: Buffer, look: CameraLook): Buffer {
  const out = Buffer.allocUnsafe(data.length);
  const [red, green, blue] = look.lut;
  for (let i = 0; i < data.length; i += 3) {
    out[i] = red[data[i]];
    out[i + 1] = green[data[i + 1]];
    out[i + 2] = blue[data[i + 2]];
  }
  return out;
}

type NamedLook = Exclude<CameraLookMode, 'auto' | 'neutral'>;

const LOOK_PRESETS: Record<NamedLook, Partial<GradingParams>> = {
  standard: { exposure: 0.3, contrast: 6, vibrance: 8, saturation: 3 },
  landscape: {
    exposure: 0.3,
    contrast: 16,
    highlights: -8,
    shadows: 8,
    vibrance: 24,
    saturation: 10,
    clarity: 8,
    sharpness: 4,
  },
  portrait: {
    exposure: 0.3,
    contrast: -4,
    highlights: -10,
    shadows: 10,
    vibrance: 10,
    saturation: -3,
    clarity: -6,
    temperature: 4,
    tint: 2,
    sharpness: 2,
  },
  vivid: {
    exposure: 0.3,
    contrast: 22,
    highlights: -6,
    shadows: 6,
    vibrance: 32,
    saturation: 16,
    clarity: 10,
    sharpness: 4,
  },
  monochrome: {
    exposure: 0.25,
    contrast: 10,
    highlights: -4,
    shadows: 4,
    clarity: 8,
    saturation: -100,
    vibrance: -100,
  },
};

export function isNamedLook(mode: CameraLookMode): mode is NamedLook {
  return mode === 'standard' || mode === 'landscape' || mode === 'portrait' || mode === 'vivid' || mode === 'monochrome';
}

/** Replaces the camera base look with a named base style, then applies the user's grading. */
export function mergeLookParams(params: GradingParams, mode: CameraLookMode): GradingParams {
  if (!isNamedLook(mode)) return params;
  const preset = LOOK_PRESETS[mode];
  const merged = { ...params } as GradingParams;
  for (const key of Object.keys(merged) as Array<keyof GradingParams>) {
    const delta = preset[key];
    if (delta === undefined) continue;
    const [min, max] = GRADING_PARAM_RANGES[key];
    merged[key] = clamp(merged[key] + delta, min, max);
  }
  if (mode === 'monochrome') {
    merged.saturation = -100;
    merged.vibrance = -100;
  }
  return merged;
}
