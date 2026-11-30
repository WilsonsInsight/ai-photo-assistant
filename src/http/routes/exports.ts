import { Router } from 'express';
import type { AppContext } from '../../context';
import type { ExportKind } from '../../domain/types';
import { HttpError } from '../errors';
import { bodyRecord, photoIds, requirePhotos } from '../body';

const KINDS: Record<string, ExportKind> = {
  grading: 'grading',
  crop: 'crop',
  combined: 'combined',
};

export function exportRoutes(ctx: AppContext): Router {
  const router = Router();

  router.post('/exports', (req, res) => {
    const body = bodyRecord(req.body);
    const ids = photoIds(body);
    requirePhotos(ctx, ids);
    if (typeof body.kind !== 'string' || !KINDS[body.kind]) {
      throw new HttpError(400, 'kind 必须是 grading、crop 或 combined');
    }
    const settings = ctx.settings.get();
    const outputDir =
      typeof body.outputDir === 'string' && body.outputDir.trim()
        ? body.outputDir
        : settings.export.defaultDir;
    if (!outputDir) throw new HttpError(400, '请先选择导出目录');
    const format =
      body.format === 'jpeg' || body.format === 'png' || body.format === 'webp'
        ? body.format
        : settings.export.format;
    const quality = typeof body.quality === 'number' ? body.quality : settings.export.quality;
    const started = ctx.exportService.start({
      photoIds: ids,
      kind: KINDS[body.kind],
      outputDir,
      format,
      quality,
    });
    res.status(202).json({ exportId: started.exportId, job: started.job });
  });

  router.get('/exports', (_req, res) => {
    res.json({ items: ctx.exports.list(30) });
  });

  router.get('/exports/:id', (req, res) => {
    const batch = ctx.exports.get(req.params.id);
    if (!batch) throw new HttpError(404, '导出批次不存在');
    res.json(batch);
  });

  router.post('/exports/:id/caption/regenerate', async (req, res) => {
    const batch = ctx.exports.get(req.params.id);
    if (!batch) throw new HttpError(404, '导出批次不存在');
    if (batch.succeeded <= 0) throw new HttpError(409, '本批次没有成功导出的照片');
    const caption = await ctx.ai.captionForExport(req.params.id, { force: true });
    res.json(caption);
  });

  router.patch('/exports/:id/caption', (req, res) => {
    const batch = ctx.exports.get(req.params.id);
    if (!batch) throw new HttpError(404, '导出批次不存在');
    const body = bodyRecord(req.body);
    if (typeof body.text !== 'string') throw new HttpError(400, 'text 必须是字符串');
    if (body.text.trim().length === 0 || body.text.trim().length > 120) {
      throw new HttpError(400, '文案长度必须在 1～120 字符之间');
    }
    res.json(ctx.exports.editCaption(req.params.id, body.text));
  });

  return router;
}
