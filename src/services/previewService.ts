import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { PREVIEWS_DIR, PREVIEW_EDGE } from '../config';
import type { CropRect, GradingParams } from '../domain/types';
import { NEUTRAL_GRADING_PARAMS } from '../domain/types';
import { normalizeCropInput, normalizeGradingParams } from '../grading/validate';
import type { PhotoRepository } from '../repositories/photoRepo';
import type { GradingRepository } from '../repositories/gradingRepo';
import type { CameraLookService, ResolvedCameraLook } from './cameraLookService';
import { canonicalJson, sha256String } from '../util/hash';
import { atomicWrite, ensureDir } from '../util/fs';
import type { ImageWorkerPool } from './workerPool';

export interface PreviewRequest {
  planId?: string;
  params?: unknown;
  cropPlanId?: string;
  crop?: unknown;
  maxEdge?: number;
}

export interface PreviewResult {
  buffer: Buffer;
  mime: string;
  width: number;
  height: number;
  cacheKey: string;
}

export class PreviewService {
  constructor(
    private readonly deps: {
      photos: PhotoRepository;
      grading: GradingRepository;
      pool: ImageWorkerPool;
      cameraLook: CameraLookService;
      previewsDir?: string;
    },
  ) {
    ensureDir(this.previewsDir());
  }

  private previewsDir(): string {
    return this.deps.previewsDir || PREVIEWS_DIR;
  }

  async base(photoId: string, maxEdge = PREVIEW_EDGE): Promise<PreviewResult> {
    const photo = this.deps.photos.get(photoId);
    if (!photo) throw new Error('照片不存在');
    const look = await this.deps.cameraLook.resolve(photo);
    return this.render(photoId, NEUTRAL_GRADING_PARAMS, null, maxEdge, look);
  }

  async adjusted(photoId: string, request: PreviewRequest): Promise<PreviewResult> {
    const photo = this.deps.photos.get(photoId);
    if (!photo) throw new Error('照片不存在');
    let params: GradingParams;
    if (request.planId) {
      const plan = this.deps.grading.getPlan(request.planId);
      if (!plan || plan.photoId !== photoId) throw new Error('调色方案不存在或不属于该照片');
      params = plan.params;
    } else if (request.params !== undefined) {
      params = normalizeGradingParams(request.params);
    } else {
      params = NEUTRAL_GRADING_PARAMS;
    }
    let crop: CropRect | null = null;
    if (request.cropPlanId) {
      const cropPlan = this.deps.grading.getCropPlan(request.cropPlanId);
      if (!cropPlan || cropPlan.photoId !== photoId) throw new Error('裁切方案不存在或不属于该照片');
      crop = { x: cropPlan.x, y: cropPlan.y, width: cropPlan.width, height: cropPlan.height };
    } else if (request.crop !== undefined && request.crop !== null) {
      crop = normalizeCropInput(request.crop);
    }
    const maxEdge = Math.max(320, Math.min(2400, request.maxEdge ?? PREVIEW_EDGE));
    const look = await this.deps.cameraLook.resolve(photo);
    return this.render(photoId, params, crop, maxEdge, look);
  }

  private async render(
    photoId: string,
    params: GradingParams,
    crop: CropRect | null,
    maxEdge: number,
    look: ResolvedCameraLook,
  ): Promise<PreviewResult> {
    const photo = this.deps.photos.getRow(photoId);
    if (!photo) throw new Error('照片不存在');
    if (!fs.existsSync(photo.path)) {
      this.deps.photos.refreshMissing(photoId);
      throw new Error('原图缺失，无法生成预览');
    }
    const key = sha256String(
      canonicalJson({
        version: 'preview-v2',
        contentHash: photo.content_hash,
        params,
        crop,
        maxEdge,
        lookMode: look.mode,
        cameraLut: look.look?.lut ?? null,
      }),
    );
    const cachePath = path.join(this.previewsDir(), `${key}.jpg`);
    if (fs.existsSync(cachePath)) {
      const buffer = await fs.promises.readFile(cachePath);
      const metadata = await sharp(buffer).metadata();
      return {
        buffer,
        mime: 'image/jpeg',
        width: metadata.width || 0,
        height: metadata.height || 0,
        cacheKey: key,
      };
    }
    const rendered = await this.deps.pool.runRender({
      inputPath: photo.path,
      params,
      crop,
      maxEdge,
      format: 'jpeg',
      quality: 88,
      lookMode: look.mode,
      cameraLook: look.look,
    });
    const buffer = Buffer.from(rendered.buffer!);
    await atomicWrite(cachePath, buffer);
    return { buffer, mime: 'image/jpeg', width: rendered.width, height: rendered.height, cacheKey: key };
  }
}
