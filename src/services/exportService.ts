import fs from 'node:fs';
import path from 'node:path';
import type { Job, Photo } from '../domain/types';
import { NEUTRAL_GRADING_PARAMS, type ExportKind } from '../domain/types';
import { validateCropRect } from '../image/renderCore';
import { normalizeGradingParams } from '../grading/validate';
import type { ExportRepository } from '../repositories/exportRepo';
import type { GradingRepository } from '../repositories/gradingRepo';
import type { PhotoRepository } from '../repositories/photoRepo';
import { ensureDir, sanitizeFilename } from '../util/fs';
import type { JobService } from './jobService';
import { NotReadyError } from './jobService';
import type { SettingsStore } from './settingsStore';
import type { CameraLookService } from './cameraLookService';
import type { ImageWorkerPool } from './workerPool';

const SUFFIX: Record<ExportKind, string> = {
  grading: 'ai-graded',
  crop: 'ai-cropped',
  combined: 'ai-graded-cropped',
};

const EXT: Record<'jpeg' | 'png' | 'webp', string> = {
  jpeg: '.jpg',
  png: '.png',
  webp: '.webp',
};

export class ExportService {
  private readonly reserved = new Set<string>();

  constructor(
    private readonly deps: {
      exports: ExportRepository;
      photos: PhotoRepository;
      grading: GradingRepository;
      jobs: JobService;
      pool: ImageWorkerPool;
      settings: SettingsStore;
      cameraLook: CameraLookService;
      captionTrigger?: (exportId: string) => Promise<void>;
    },
  ) {}

  start(input: {
    photoIds: string[];
    kind: ExportKind;
    outputDir: string;
    format?: 'jpeg' | 'png' | 'webp';
    quality?: number;
  }): { exportId: string; job: Job } {
    const ids = [...new Set(input.photoIds)];
    if (ids.length === 0) throw new Error('请选择至少一张照片');
    const outputDir = path.resolve(input.outputDir);
    if (!path.isAbsolute(input.outputDir)) {
      throw new Error('导出目录必须是绝对路径');
    }
    ensureDir(outputDir);
    const stat = fs.statSync(outputDir);
    if (!stat.isDirectory()) throw new Error('导出路径不是目录');
    const settings = this.deps.settings.get();
    const format = input.format ?? settings.export.format;
    if (!['jpeg', 'png', 'webp'].includes(format)) throw new Error('不支持的导出格式');
    const quality = Math.max(40, Math.min(100, Math.round(input.quality ?? settings.export.quality)));
    const exportId = this.deps.exports.create({
      kind: input.kind,
      outputDir,
      format,
      quality,
      total: ids.length,
    });

    const prepared = ids.map((photoId) => {
      const plan = input.kind === 'grading' || input.kind === 'combined'
        ? this.deps.grading.getApplied(photoId)
        : null;
      const crop = input.kind === 'crop' || input.kind === 'combined'
        ? this.deps.grading.getAppliedCrop(photoId)
        : null;
      const itemId = this.deps.exports.addItem({
        exportId,
        photoId,
        planId: plan?.id ?? null,
        cropPlanId: crop?.id ?? null,
      });
      return { photoId, itemId, plan, crop };
    });

    const byPhoto = new Map(prepared.map((item) => [item.photoId, item]));
    const job = this.deps.jobs.start({
      type: 'export',
      photoIds: ids,
      options: {
        exportId,
        kind: input.kind,
        outputDir,
        format,
        quality,
      },
      concurrency: Math.max(1, settings.tasks.imageConcurrency),
      runner: async (photoId, context) => {
        const item = photoId ? byPhoto.get(photoId) : undefined;
        if (!photoId || !item) throw new Error('导出项不存在');
        try {
          const result = await this.exportOne({
            photoId,
            kind: input.kind,
            outputDir,
            format,
            quality,
            signal: context.signal,
          });
          this.deps.exports.setItem(item.itemId, 'success', result.outputPath, null);
          return result;
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          const status = error instanceof NotReadyError ? 'not_ready' : 'failed';
          this.deps.exports.setItem(item.itemId, status, null, message);
          throw error;
        }
      },
      onFinished: async (finishedJob) => {
        const batch = this.deps.exports.get(exportId);
        if (!batch) return;
        const succeeded = batch.items.filter((item) => item.status === 'success').length;
        const failed = batch.items.filter((item) => item.status !== 'success').length;
        if (finishedJob.status === 'cancelled') {
          this.deps.exports.setStatus(exportId, 'cancelled', succeeded, failed);
          return;
        }
        this.deps.exports.setStatus(
          exportId,
          succeeded === 0 ? 'failed' : failed === 0 ? 'completed' : 'partial',
          succeeded,
          failed,
        );
        if (succeeded > 0 && this.deps.captionTrigger) {
          await this.deps.captionTrigger(exportId);
        }
      },
    });
    return { exportId, job };
  }

  private async exportOne(input: {
    photoId: string;
    kind: ExportKind;
    outputDir: string;
    format: 'jpeg' | 'png' | 'webp';
    quality: number;
    signal: AbortSignal;
  }): Promise<{ outputPath: string; width: number; height: number; planId: string | null; cropPlanId: string | null }> {
    const photo = this.requirePhoto(input.photoId);
    let planId: string | null = null;
    let cropPlanId: string | null = null;
    let params = NEUTRAL_GRADING_PARAMS;
    let crop = null as null | { x: number; y: number; width: number; height: number };
    if (input.kind === 'grading' || input.kind === 'combined') {
      const plan = this.deps.grading.getApplied(input.photoId);
      if (!plan) throw new NotReadyError('缺少已应用的调色方案，请先生成并应用调色方案');
      planId = plan.id;
      params = normalizeGradingParams(plan.params);
    }
    if (input.kind === 'crop' || input.kind === 'combined') {
      const cropPlan = this.deps.grading.getAppliedCrop(input.photoId);
      if (!cropPlan) throw new NotReadyError('缺少已应用的裁切方案，请先生成并应用裁切方案');
      cropPlanId = cropPlan.id;
      const validated = validateCropRect({
        x: cropPlan.x,
        y: cropPlan.y,
        width: cropPlan.width,
        height: cropPlan.height,
      });
      if (!validated.ok) throw new Error(`裁切方案无效: ${validated.error}`);
      crop = validated.rect;
    }
    const ext = EXT[input.format];
    const base = sanitizeFilename(
      `${path.parse(photo.filename).name}-${SUFFIX[input.kind]}`,
      `photo-${SUFFIX[input.kind]}`,
    );
    const outputPath = this.reservePath(input.outputDir, base, ext);
    const look = await this.deps.cameraLook.resolve(photo, input.signal);
    const rendered = await this.deps.pool.runRender(
      {
        inputPath: photo.path,
        params,
        crop,
        maxEdge: null,
        format: input.format,
        quality: input.quality,
        outputPath,
        lookMode: look.mode,
        cameraLook: look.look,
      },
      input.signal,
    );
    if (!fs.existsSync(outputPath) || fs.statSync(outputPath).size === 0) {
      throw new Error('导出文件未生成或为空');
    }
    return { outputPath, width: rendered.width, height: rendered.height, planId, cropPlanId };
  }

  private reservePath(dir: string, base: string, ext: string): string {
    let candidate = path.join(dir, `${base}${ext}`);
    let index = 1;
    while (fs.existsSync(candidate) || this.reserved.has(candidate)) {
      candidate = path.join(dir, `${base}-${index}${ext}`);
      index += 1;
      if (index > 10_000) throw new Error('无法生成不重名的输出文件名');
    }
    this.reserved.add(candidate);
    return candidate;
  }

  private requirePhoto(photoId: string): Photo {
    const photo = this.deps.photos.get(photoId);
    if (!photo) throw new Error('照片不存在');
    if (photo.missing) throw new Error('原图缺失，无法导出');
    return photo;
  }
}
