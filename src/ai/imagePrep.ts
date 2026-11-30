import sharp from 'sharp';
import type { OverlayOptions } from 'sharp';
import { MAX_UPLOAD_EDGE, AI_MAX_IMAGE_BYTES } from '../config';
import type { AiTaskImage } from '../domain/types';
import { decodeOriented } from '../image/renderCore';

/** Produces a small, metadata-free JPEG for model analysis. GPS/EXIF is never forwarded. */
export async function prepareAiImage(inputPath: string, maxEdge = MAX_UPLOAD_EDGE): Promise<AiTaskImage> {
  const decoded = await decodeOriented(inputPath, maxEdge);
  const { data, info } = await sharp(decoded.data, {
    raw: { width: decoded.width, height: decoded.height, channels: 3 },
  })
    .jpeg({ quality: 82, chromaSubsampling: '4:4:4' })
    .toBuffer({ resolveWithObject: true });
  if (data.length > AI_MAX_IMAGE_BYTES) {
    throw new Error(`分析图体积过大: ${(data.length / 1024 / 1024).toFixed(1)}MB`);
  }
  return { buffer: data, mime: 'image/jpeg', width: info.width, height: info.height };
}

export async function makeContactSheet(paths: string[], maxItems = 4): Promise<Buffer | null> {
  const usable = paths.slice(0, maxItems);
  if (usable.length === 0) return null;
  const cell = 512;
  const size = usable.length === 1 ? 768 : 1024;
  const composites: OverlayOptions[] = [];
  for (let i = 0; i < usable.length; i += 1) {
    try {
      const tile = await sharp(usable[i], { failOn: 'none' })
        .rotate()
        .resize(cell, cell, { fit: 'cover' })
        .jpeg({ quality: 80 })
        .toBuffer();
      const x = (i % 2) * cell;
      const y = Math.floor(i / 2) * cell;
      composites.push({ input: tile, left: x, top: y });
    } catch {
      // Skip unreadable exports; metadata still describes the batch.
    }
  }
  if (composites.length === 0) return null;
  const canvas = sharp({
    create: {
      width: size,
      height: size,
      channels: 3,
      background: { r: 24, g: 24, b: 24 },
    },
  })
    .composite(composites)
    .jpeg({ quality: 80 });
  return canvas.toBuffer();
}
