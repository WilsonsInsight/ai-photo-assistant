import fs from 'node:fs';
import path from 'node:path';
import { Router } from 'express';
import { makeRawThumbnail, makeThumbnail, migrateLegacyThumbnail } from '../../services/importService';
import { isRawPath } from '../../image/rawDecode';
import { thumbnailPath } from '../../util/thumbs';
import type { AppContext } from '../../context';
import { CAMERA_LOOK_MODES, type CameraLookMode, type PhotoListQuery, type PhotoView, type ScoreKind } from '../../domain/types';
import { HttpError } from '../errors';
import { bodyRecord } from '../body';

function numberParam(value: unknown): number | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

export function photoRoutes(ctx: AppContext): Router {
  const router = Router();

  router.get('/photos', (req, res) => {
    const view = req.query.view as PhotoView | undefined;
    if (view && !['all', 'uncolored', 'colored'].includes(view)) throw new HttpError(400, 'view 参数无效');
    const scoreKind = req.query.scoreKind as ScoreKind | undefined;
    if (scoreKind && !['effective', 'local', 'ai'].includes(scoreKind)) {
      throw new HttpError(400, 'scoreKind 参数无效');
    }
    const query: PhotoListQuery = {
      view: view || 'all',
      search: typeof req.query.search === 'string' ? req.query.search : undefined,
      tag: typeof req.query.tag === 'string' ? req.query.tag : undefined,
      albumId: typeof req.query.albumId === 'string' ? req.query.albumId : undefined,
      scoreKind: scoreKind || 'effective',
      minScore: numberParam(req.query.minScore),
      sort: ['score-desc', 'score-asc', 'name', 'newest', 'imported'].includes(String(req.query.sort))
        ? (req.query.sort as PhotoListQuery['sort'])
        : 'newest',
      limit: numberParam(req.query.limit) ?? 300,
      offset: numberParam(req.query.offset) ?? 0,
    };
    res.json(ctx.photos.list(query));
  });

  router.get('/photos/:id', (req, res) => {
    const photo = ctx.photos.get(req.params.id);
    if (!photo) throw new HttpError(404, '照片不存在');
    res.json({
      photo,
      plans: ctx.grading.listPlans(photo.id),
      cropPlans: ctx.grading.listCropPlans(photo.id),
      styleRecommendations: ctx.ai.listStyleResults(photo.id),
    });
  });

  router.patch('/photos/:id/camera-look', (req, res) => {
    const photo = ctx.photos.get(req.params.id);
    if (!photo) throw new HttpError(404, '照片不存在');
    const mode = bodyRecord(req.body).mode;
    if (typeof mode !== 'string' || !CAMERA_LOOK_MODES.includes(mode as CameraLookMode)) {
      throw new HttpError(400, `mode 必须是 ${CAMERA_LOOK_MODES.join(' / ')}`);
    }
    ctx.photos.setCameraLook(photo.id, mode as CameraLookMode);
    res.json({ photo: ctx.photos.get(photo.id) });
  });

  router.post('/photos/import', async (req, res) => {
    const body = bodyRecord(req.body);
    if (typeof body.directory !== 'string' || !body.directory.trim()) {
      throw new HttpError(400, 'directory 必须是绝对路径');
    }
    if (!path.isAbsolute(body.directory)) throw new HttpError(400, 'directory 必须是绝对路径');
    const report = await ctx.imports.importDirectory({
      directory: body.directory,
      recursive: body.recursive !== false,
    });
    res.json(report);
  });

  router.post('/photos/rescan', (_req, res) => {
    const changed = ctx.photos.rescanMissing();
    res.json({ changed });
  });

  router.get('/photos/:id/thumbnail', async (req, res) => {
    const row = ctx.photos.getRow(req.params.id);
    if (!row) throw new HttpError(404, '照片不存在');
    if (!fs.existsSync(row.path)) {
      ctx.photos.refreshMissing(row.id);
      throw new HttpError(404, '原图缺失');
    }
    const thumbPath = thumbnailPath(ctx.thumbsDir, row.id);
    if (!fs.existsSync(thumbPath)) {
      const legacyPath = path.join(ctx.thumbsDir, `${row.id}.webp`);
      const migrated = await migrateLegacyThumbnail(
        legacyPath,
        thumbPath,
        isRawPath(row.path) ? row.orientation ?? 1 : 0,
      );
      if (!migrated) {
        if (isRawPath(row.path)) {
          await makeRawThumbnail(row.path, row.id, ctx.thumbsDir, true, row.orientation ?? 1);
        } else {
          await makeThumbnail(row.path, row.id, ctx.thumbsDir, true);
        }
      }
    }
    res.set('Content-Type', 'image/webp');
    res.set('Cache-Control', 'private, max-age=300');
    res.set('ETag', `"${row.content_hash}"`);
    res.send(await fs.promises.readFile(thumbPath));
  });

  router.get('/photos/:id/base-preview', async (req, res) => {
    const requested = numberParam(req.query.maxEdge);
    const maxEdge = Math.max(320, Math.min(2400, requested ?? 1400));
    const result = await ctx.previews.base(req.params.id, maxEdge);
    const etag = `"${result.cacheKey}"`;
    if (req.headers['if-none-match'] === etag) {
      res.status(304).end();
      return;
    }
    res.set('Content-Type', result.mime);
    res.set('Cache-Control', 'private, no-cache');
    res.set('ETag', etag);
    res.send(result.buffer);
  });

  router.post('/photos/:id/preview', async (req, res) => {
    const body = bodyRecord(req.body);
    const result = await ctx.previews.adjusted(req.params.id, {
      planId: typeof body.planId === 'string' ? body.planId : undefined,
      params: body.params,
      cropPlanId: typeof body.cropPlanId === 'string' ? body.cropPlanId : undefined,
      crop: body.crop,
      maxEdge: typeof body.maxEdge === 'number' ? body.maxEdge : undefined,
    });
    res.set('Content-Type', result.mime);
    res.set('Cache-Control', 'private, no-store');
    res.send(result.buffer);
  });

  router.post('/photos/:id/manual-score', (req, res) => {
    const photo = ctx.photos.getRow(req.params.id);
    if (!photo) throw new HttpError(404, '照片不存在');
    const body = bodyRecord(req.body);
    const score = Number(body.score);
    if (!Number.isInteger(score) || score < 1 || score > 10) {
      throw new HttpError(400, '人工评分必须是 1～10 的整数');
    }
    const note = typeof body.note === 'string' ? body.note.slice(0, 500) : null;
    res.json(ctx.scores.setManual(photo.id, score, note));
  });

  router.delete('/photos/:id/manual-score', (req, res) => {
    const photo = ctx.photos.getRow(req.params.id);
    if (!photo) throw new HttpError(404, '照片不存在');
    ctx.scores.clearManual(photo.id);
    res.json({ ok: true });
  });

  router.post('/photos/:id/tags', (req, res) => {
    const photo = ctx.photos.getRow(req.params.id);
    if (!photo) throw new HttpError(404, '照片不存在');
    const name = bodyRecord(req.body).name;
    if (typeof name !== 'string') throw new HttpError(400, 'name 必须是字符串');
    const result = ctx.tags.add(photo.id, name, 'manual');
    res.json(result);
  });

  router.patch('/tags/:tagId', (req, res) => {
    const tagId = Number(req.params.tagId);
    if (!Number.isInteger(tagId)) throw new HttpError(400, '标签 ID 无效');
    const name = bodyRecord(req.body).name;
    if (typeof name !== 'string') throw new HttpError(400, 'name 必须是字符串');
    res.json(ctx.tags.rename(tagId, name));
  });

  router.delete('/tags/:tagId', (req, res) => {
    const tagId = Number(req.params.tagId);
    if (!Number.isInteger(tagId)) throw new HttpError(400, '标签 ID 无效');
    ctx.tags.delete(tagId);
    res.json({ ok: true });
  });

  return router;
}
