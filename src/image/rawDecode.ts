import path from 'node:path';
import sharp, { type Sharp } from 'sharp';
import { RAW_EXTENSIONS } from '../config';
import type { RawImage } from './types';

export interface RawMetadata {
  width: number;
  height: number;
  orientation: number;
  camera: string | null;
  cameraMake: string | null;
  cameraModel: string | null;
  rawWidth: number;
  rawHeight: number;
}

export interface RawThumbnail {
  data: Buffer;
  source: 'embedded-preview' | 'raw-half-size';
}

/** Applies the EXIF orientation to a Sharp pipeline without relying on embedded EXIF. */
export function applyOrientation(pipeline: Sharp, orientation: number): Sharp {
  switch (orientation) {
    case 2:
      return pipeline.flop();
    case 3:
      return pipeline.rotate(180);
    case 4:
      return pipeline.flip();
    case 5:
      return pipeline.rotate(90).flop();
    case 6:
      return pipeline.rotate(90);
    case 7:
      return pipeline.rotate(270).flop();
    case 8:
      return pipeline.rotate(270);
    default:
      return pipeline;
  }
}

export interface EmbeddedPreview {
  data: Buffer;
  width: number;
  height: number;
  orientation: number;
}

/** Embedded camera JPEG (a medium/large preview). Used for camera-appearance calibration and thumbnails. */
export async function readEmbeddedPreview(filePath: string): Promise<EmbeddedPreview | null> {
  const { FlashRaw } = await import('flashraw');
  const raw = await FlashRaw.openFile(filePath);
  try {
    const descriptors = raw.previews
      .filter((item) => item.encoding === 'jpeg' && item.width >= 1200 && item.width <= 3000)
      .sort((a, b) => b.width - a.width);
    const chosen = descriptors[0] || raw.previews.find((item) => item.kind === 'full-size');
    const preview = chosen
      ? await raw.preview({ index: chosen.index } as { index: number })
      : await raw.preview();
    if (!preview?.data?.length) return null;
    return {
      data: Buffer.from(preview.data),
      width: preview.width,
      height: preview.height,
      orientation: preview.orientation,
    };
  } finally {
    raw.close();
  }
}

export function isRawPath(filePath: string): boolean {
  return Boolean(RAW_EXTENSIONS[path.extname(filePath).toLowerCase()]);
}

export function orientedRawSize(width: number, height: number, orientation: number): { width: number; height: number } {
  return orientation >= 5 && orientation <= 8
    ? { width: height, height: width }
    : { width, height };
}

export async function readRawMetadata(filePath: string): Promise<RawMetadata> {
  const { readMetadata } = await import('flashraw');
  const metadata = await readMetadata(filePath);
  const size = orientedRawSize(metadata.width, metadata.height, metadata.orientation);
  return {
    width: size.width,
    height: size.height,
    orientation: metadata.orientation,
    camera: metadata.camera?.name ?? null,
    cameraMake: metadata.camera?.make ?? null,
    cameraModel: metadata.camera?.name ?? metadata.camera?.model ?? null,
    rawWidth: metadata.width,
    rawHeight: metadata.height,
  };
}

/**
 * Decodes sensor data with FlashRaw's Rust/WASM decoder. `rgba8` is display-ready sRGB with
 * EXIF orientation already applied, so callers must not rotate it again.
 */
export async function decodeRawRgba(
  filePath: string,
  options: { halfSize?: boolean } = {},
): Promise<RawImage> {
  const { FlashRaw } = await import('flashraw');
  const raw = await FlashRaw.openFile(filePath);
  try {
    const frame = await raw.decode({
      output: 'rgba8',
      demosaic: options.halfSize ? 'half-size' : 'auto',
      highlights: 'blend',
      crop: true,
    });
    return {
      data: Buffer.from(frame.data.buffer, frame.data.byteOffset, frame.data.byteLength),
      width: frame.width,
      height: frame.height,
    };
  } finally {
    raw.close();
  }
}

/**
 * The grid thumbnail may use the camera's embedded preview because it is only a small UI asset.
 * Scoring, previews and exports always call decodeRawRgba() and never use this preview as a
 * substitute for sensor data.
 */
export async function makeRawThumbnailBuffer(
  filePath: string,
  orientation = 1,
): Promise<RawThumbnail | null> {
  const { FlashRaw } = await import('flashraw');
  const raw = await FlashRaw.openFile(filePath);
  try {
    const descriptors = raw.previews
      .filter((item) => item.encoding === 'jpeg' && item.width >= 1200 && item.width <= 3000)
      .sort((a, b) => b.width - a.width);
    const chosen = descriptors[0] || raw.previews.find((item) => item.kind === 'full-size');
    const preview = chosen
      ? await raw.preview({ index: chosen.index } as { index: number })
      : await raw.preview();
    if (preview?.data?.length) {
      let pipeline = sharp(Buffer.from(preview.data), { failOn: 'none' });
      pipeline = applyOrientation(pipeline, preview.orientation || orientation || 1);
      const buffer = await pipeline.jpeg({ quality: 82 }).toBuffer();
      return { data: buffer, source: 'embedded-preview' };
    }
  } catch {
    // Fall through to a real half-size RAW decode.
  } finally {
    raw.close();
  }
  try {
    const frame = await decodeRawRgba(filePath, { halfSize: true });
    const buffer = await sharp(frame.data, {
      raw: { width: frame.width, height: frame.height, channels: 4 },
    })
      .removeAlpha()
      .jpeg({ quality: 82 })
      .toBuffer();
    return { data: buffer, source: 'raw-half-size' };
  } catch {
    return null;
  }
}
