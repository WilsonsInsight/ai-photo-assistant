import sharp from 'sharp';
import { atomicWrite } from '../util/fs';
import type { CameraLook, CameraLookMode, CropRect, GradingParams } from '../domain/types';
import { isRawPath, decodeRawRgba } from './rawDecode';
import { applyCameraLook, mergeLookParams } from './cameraLook';
import type { RawImage } from './types';

export type { RawImage } from './types';

export interface RenderOptions {
  inputPath: string;
  params: GradingParams;
  crop?: CropRect | null;
  maxEdge?: number | null;
  format: 'jpeg' | 'png' | 'webp';
  quality: number;
  outputPath?: string;
  lookMode?: CameraLookMode;
  cameraLook?: CameraLook | null;
}

export interface RenderResult extends RawImage {
  buffer: Buffer;
}

function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}

function srgbToLinear(value: number): number {
  const v = value / 255;
  return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
}

function linearToSrgb(value: number): number {
  const v = clamp(value, 0, 1);
  return v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055;
}

function kelvinRgb(kelvin: number): [number, number, number] {
  const temp = clamp(kelvin, 1000, 40000) / 100;
  let r: number;
  let g: number;
  let b: number;
  if (temp <= 66) {
    r = 255;
    g = 99.4708025861 * Math.log(temp) - 161.1195681661;
    b = temp <= 19 ? 0 : 138.5177312231 * Math.log(temp - 10) - 305.0447927307;
  } else {
    r = 329.698727446 * (temp - 60) ** -0.1332047592;
    g = 288.1221695283 * (temp - 60) ** -0.0755148492;
    b = 255;
  }
  return [clamp(r, 0, 255), clamp(g, 0, 255), clamp(b, 0, 255)];
}

/** Color gains for the in-app engine. XMP uses the same Kelvin mapping in xmp.ts. */
export function whiteBalanceGains(temperature: number, tint: number): [number, number, number] {
  const kelvin = clamp(6500 + temperature * 55, 2000, 12000);
  const [tr, tg, tb] = kelvinRgb(kelvin);
  const [br, bg, bb] = kelvinRgb(6500);
  let r = tr / Math.max(1, br);
  let g = tg / Math.max(1, bg);
  let b = tb / Math.max(1, bb);
  const t = tint / 100;
  g *= 1 - 0.3 * t;
  r *= 1 + 0.08 * t;
  b *= 1 + 0.08 * t;
  const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  if (luma > 0) {
    r /= luma;
    g /= luma;
    b /= luma;
  }
  return [r, g, b];
}

function boxBlurLuma(source: Float32Array, width: number, height: number, radius: number): Float32Array {
  if (radius <= 0) return source;
  const temp = new Float32Array(source.length);
  const out = new Float32Array(source.length);
  const diameter = radius * 2 + 1;
  for (let y = 0; y < height; y += 1) {
    const row = y * width;
    let sum = 0;
    for (let x = -radius; x <= radius; x += 1) sum += source[row + clamp(x, 0, width - 1)];
    temp[row] = sum / diameter;
    for (let x = 1; x < width; x += 1) {
      sum += source[row + clamp(x + radius, 0, width - 1)] - source[row + clamp(x - radius - 1, 0, width - 1)];
      temp[row + x] = sum / diameter;
    }
  }
  for (let x = 0; x < width; x += 1) {
    let sum = 0;
    for (let y = -radius; y <= radius; y += 1) sum += temp[clamp(y, 0, height - 1) * width + x];
    out[x] = sum / diameter;
    for (let y = 1; y < height; y += 1) {
      sum +=
        temp[clamp(y + radius, 0, height - 1) * width + x] -
        temp[clamp(y - radius - 1, 0, height - 1) * width + x];
      out[y * width + x] = sum / diameter;
    }
  }
  return out;
}

function noiseReduce(data: Buffer, width: number, height: number, strength: number): Buffer {
  const amount = (clamp(strength, 0, 100) / 100) * 0.85;
  if (amount <= 0) return data;
  const source = new Uint8Array(data);
  const out = Buffer.allocUnsafe(data.length);
  const mix = new Float32Array(3);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const idx = (y * width + x) * 3;
      for (let c = 0; c < 3; c += 1) {
        let sum = 0;
        let count = 0;
        for (let dy = -1; dy <= 1; dy += 1) {
          const yy = y + dy;
          if (yy < 0 || yy >= height) continue;
          for (let dx = -1; dx <= 1; dx += 1) {
            const xx = x + dx;
            if (xx < 0 || xx >= width) continue;
            sum += source[(yy * width + xx) * 3 + c];
            count += 1;
          }
        }
        mix[c] = sum / count;
        out[idx + c] = Math.round(source[idx + c] * (1 - amount) + mix[c] * amount);
      }
    }
  }
  return out;
}

export function applyGrading(
  data: Buffer,
  width: number,
  height: number,
  params: GradingParams,
): Buffer {
  const pixels = width * height;
  if (pixels === 0) throw new Error('没有可处理的像素');
  const source = noiseReduce(data, width, height, params.noiseReduction);
  const exposure = clamp(params.exposure, -2, 2);
  const exposureFactor = 2 ** exposure;
  const contrast = clamp(params.contrast, -100, 100) / 100;
  const highlights = clamp(params.highlights, -100, 100) / 100;
  const shadows = clamp(params.shadows, -100, 100) / 100;
  const whites = clamp(params.whites, -100, 100) / 100;
  const blacks = clamp(params.blacks, -100, 100) / 100;
  const dehaze = clamp(params.dehaze, -100, 100) / 100;
  const vibrance = clamp(params.vibrance, -100, 100) / 100;
  const saturation = clamp(params.saturation, -100, 100) / 100;
  const clarity = clamp(params.clarity, -100, 100) / 100;
  const sharpness = clamp(params.sharpness, 0, 100) / 100;
  const [gainR, gainG, gainB] = whiteBalanceGains(params.temperature, params.tint);

  const toneLut = new Uint8Array(256);
  for (let i = 0; i < 256; i += 1) {
    let value = linearToSrgb(srgbToLinear(i) * exposureFactor);
    value = (value - 0.5) * (1 + contrast * 1.2) + 0.5;
    let highlightMask = clamp((value - 0.5) * 2, 0, 1);
    highlightMask = highlightMask * highlightMask * (3 - 2 * highlightMask);
    if (highlights >= 0) value += highlights * 0.35 * highlightMask * (1 - value);
    else value += highlights * 0.35 * highlightMask * value;
    let shadowMask = clamp(1 - value * 2, 0, 1);
    shadowMask = shadowMask * shadowMask * (3 - 2 * shadowMask);
    if (shadows >= 0) value += shadows * 0.35 * shadowMask * (1 - value);
    else value += shadows * 0.35 * shadowMask * value;
    let whiteMask = clamp((value - 0.65) / 0.35, 0, 1);
    whiteMask = whiteMask * whiteMask * (3 - 2 * whiteMask);
    value += whites * 0.18 * whiteMask;
    let blackMask = clamp(1 - value / 0.35, 0, 1);
    blackMask = blackMask * blackMask * (3 - 2 * blackMask);
    value += blacks * 0.18 * blackMask;
    toneLut[i] = Math.round(clamp(value, 0, 1) * 255);
  }

  const out = new Uint8ClampedArray(pixels * 3);
  const luma = new Float32Array(pixels);
  for (let i = 0, p = 0; i < pixels; i += 1, p += 3) {
    let r = toneLut[source[p]] * gainR;
    let g = toneLut[source[p + 1]] * gainG;
    let b = toneLut[source[p + 2]] * gainB;
    if (dehaze !== 0) {
      if (dehaze > 0) {
        r = (r - 0.45 * 255) * (1 + 0.8 * dehaze) + 0.45 * 255;
        g = (g - 0.45 * 255) * (1 + 0.8 * dehaze) + 0.45 * 255;
        b = (b - 0.45 * 255) * (1 + 0.8 * dehaze) + 0.45 * 255;
      } else {
        const k = -dehaze;
        r = r * (1 - 0.45 * k) + 0.7 * 255 * 0.45 * k;
        g = g * (1 - 0.45 * k) + 0.7 * 255 * 0.45 * k;
        b = b * (1 - 0.45 * k) + 0.7 * 255 * 0.45 * k;
      }
    }
    r = clamp(r, 0, 255);
    g = clamp(g, 0, 255);
    b = clamp(b, 0, 255);
    let l = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    if (saturation !== 0) {
      const factor = 1 + saturation;
      r = l + (r - l) * factor;
      g = l + (g - l) * factor;
      b = l + (b - l) * factor;
    }
    if (vibrance !== 0) {
      const max = Math.max(r, g, b);
      const min = Math.min(r, g, b);
      const sat = max > 0 ? (max - min) / max : 0;
      const factor = 1 + vibrance * 0.8 * (1 - sat);
      r = l + (r - l) * factor;
      g = l + (g - l) * factor;
      b = l + (b - l) * factor;
    }
    r = clamp(r, 0, 255);
    g = clamp(g, 0, 255);
    b = clamp(b, 0, 255);
    out[p] = r;
    out[p + 1] = g;
    out[p + 2] = b;
    l = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    luma[i] = l;
  }

  if (clarity !== 0 || sharpness !== 0) {
    const clarityBlur = clarity !== 0 ? boxBlurLuma(luma, width, height, 2) : null;
    const sharpenBlur = sharpness !== 0 ? boxBlurLuma(luma, width, height, 1) : null;
    for (let i = 0, p = 0; i < pixels; i += 1, p += 3) {
      let delta = 0;
      if (clarityBlur) delta += clarity * 0.8 * (luma[i] - clarityBlur[i]);
      if (sharpenBlur) delta += sharpness * 1.6 * (luma[i] - sharpenBlur[i]);
      if (delta !== 0) {
        out[p] = clamp(out[p] + delta, 0, 255);
        out[p + 1] = clamp(out[p + 1] + delta, 0, 255);
        out[p + 2] = clamp(out[p + 2] + delta, 0, 255);
      }
    }
  }

  return Buffer.from(out.buffer);
}

export function cropRaw(image: RawImage, rect: CropRect): RawImage {
  const left = clamp(Math.round(rect.x * image.width), 0, image.width - 1);
  const top = clamp(Math.round(rect.y * image.height), 0, image.height - 1);
  const right = clamp(Math.round((rect.x + rect.width) * image.width), left + 1, image.width);
  const bottom = clamp(Math.round((rect.y + rect.height) * image.height), top + 1, image.height);
  const width = right - left;
  const height = bottom - top;
  if (width === image.width && height === image.height && left === 0 && top === 0) {
    return image;
  }
  const out = Buffer.allocUnsafe(width * height * 3);
  const rowBytes = width * 3;
  for (let y = 0; y < height; y += 1) {
    const sourceStart = ((top + y) * image.width + left) * 3;
    image.data.copy(out, y * rowBytes, sourceStart, sourceStart + rowBytes);
  }
  return { data: out, width, height };
}

export async function decodeOriented(inputPath: string, maxEdge?: number | null): Promise<RawImage> {
  if (isRawPath(inputPath)) {
    // FlashRaw rgba8 is display-ready sRGB with EXIF orientation applied. Never use the
    // camera's embedded JPEG here; this is real sensor decoding.
    const raw = await decodeRawRgba(inputPath, { halfSize: Boolean(maxEdge && maxEdge > 0) });
    let pipeline = sharp(raw.data, {
      raw: { width: raw.width, height: raw.height, channels: 4 },
    }).removeAlpha();
    if (maxEdge && maxEdge > 0) {
      pipeline = pipeline.resize({
        width: maxEdge,
        height: maxEdge,
        fit: 'inside',
        withoutEnlargement: true,
      });
    }
    const { data, info } = await pipeline
      .toColourspace('srgb')
      .raw()
      .toBuffer({ resolveWithObject: true });
    if (info.channels !== 3) throw new Error(`RAW 解码通道数异常: ${info.channels}`);
    return { data, width: info.width, height: info.height };
  }
  let pipeline = sharp(inputPath, { failOn: 'none', limitInputPixels: 500_000_000 })
    .rotate()
    .flatten({ background: '#ffffff' });
  if (maxEdge && maxEdge > 0) {
    pipeline = pipeline.resize({
      width: maxEdge,
      height: maxEdge,
      fit: 'inside',
      withoutEnlargement: true,
    });
  }
  const { data, info } = await pipeline
    .removeAlpha()
    .toColourspace('srgb')
    .raw()
    .toBuffer({ resolveWithObject: true });
  if (info.channels !== 3) throw new Error(`解码通道数异常: ${info.channels}`);
  return { data, width: info.width, height: info.height };
}

export async function encodeRaw(
  image: RawImage,
  format: 'jpeg' | 'png' | 'webp',
  quality: number,
): Promise<Buffer> {
  const pipeline = sharp(image.data, {
    raw: { width: image.width, height: image.height, channels: 3 },
  }).withIccProfile('srgb');
  if (format === 'jpeg') {
    return pipeline
      .jpeg({ quality: clamp(Math.round(quality), 40, 100), chromaSubsampling: '4:4:4' })
      .toBuffer();
  }
  if (format === 'png') {
    return pipeline.png({ compressionLevel: 9 }).toBuffer();
  }
  return pipeline.webp({ quality: clamp(Math.round(quality), 40, 100) }).toBuffer();
}

export async function renderImage(options: RenderOptions): Promise<RenderResult> {
  const decoded = await decodeOriented(options.inputPath, options.maxEdge);
  const cropped = options.crop ? cropRaw(decoded, options.crop) : decoded;
  const base = options.cameraLook
    ? applyCameraLook(cropped.data, options.cameraLook)
    : cropped.data;
  const params = mergeLookParams(options.params, options.lookMode || 'auto');
  const graded = applyGrading(base, cropped.width, cropped.height, params);
  const buffer = await encodeRaw(
    { data: graded, width: cropped.width, height: cropped.height },
    options.format,
    options.quality,
  );
  if (options.outputPath) {
    await atomicWrite(options.outputPath, buffer);
  }
  return { data: graded, width: cropped.width, height: cropped.height, buffer };
}

/** Validates a normalized crop against [0,1] and a minimum size, clamping edges. */
export function validateCropRect(
  rect: CropRect,
  minSize = 0.02,
): { ok: true; rect: CropRect } | { ok: false; error: string } {
  const values = [rect.x, rect.y, rect.width, rect.height];
  if (!values.every((v) => Number.isFinite(v))) return { ok: false, error: '裁切坐标包含非有限数值' };
  if (rect.width < minSize || rect.height < minSize) {
    return { ok: false, error: `裁切宽高不得小于 ${(minSize * 100).toFixed(0)}%` };
  }
  const x = clamp(rect.x, 0, 1 - minSize);
  const y = clamp(rect.y, 0, 1 - minSize);
  const width = clamp(rect.width, minSize, 1 - x);
  const height = clamp(rect.height, minSize, 1 - y);
  if (width < minSize || height < minSize) return { ok: false, error: '裁切范围超出图片边界' };
  if (x + width > 1.000001 || y + height > 1.000001) {
    return { ok: false, error: '裁切范围超出图片边界' };
  }
  return { ok: true, rect: { x, y, width, height } };
}
