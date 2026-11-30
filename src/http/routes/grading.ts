import { Router } from 'express';
import type { AppContext } from '../../context';
import { buildXmpForPlan, installXmpPreset } from '../../grading/xmp';
import { normalizeCropInput, normalizeGradingParams } from '../../grading/validate';
import { HttpError } from '../errors';
import { bodyRecord } from '../body';

function requirePhoto(ctx: AppContext, id: string) {
  const row = ctx.photos.getRow(id);
  if (!row) throw new HttpError(404, '照片不存在');
  return row;
}

export function gradingRoutes(ctx: AppContext): Router {
  const router = Router();

  router.get('/photos/:id/grading/plans', (req, res) => {
    requirePhoto(ctx, req.params.id);
    res.json({
      plans: ctx.grading.listPlans(req.params.id),
      applied: ctx.grading.getApplied(req.params.id),
    });
  });

  router.post('/photos/:id/grading/plans', (req, res) => {
    requirePhoto(ctx, req.params.id);
    const body = bodyRecord(req.body);
    const params = normalizeGradingParams(body.params);
    const plan = ctx.grading.createPlan({
      photoId: req.params.id,
      params,
      source: 'manual',
      styleName: typeof body.name === 'string' ? body.name.slice(0, 80) : null,
    });
    res.status(201).json({ plan });
  });

  router.post('/photos/:id/grading/apply', (req, res) => {
    requirePhoto(ctx, req.params.id);
    const body = bodyRecord(req.body);
    if (typeof body.planId !== 'string') throw new HttpError(400, 'planId 必须是字符串');
    const plan = ctx.grading.applyPlan(req.params.id, body.planId);
    res.json({ plan, photo: ctx.photos.get(req.params.id) });
  });

  router.delete('/photos/:id/grading/apply', (req, res) => {
    requirePhoto(ctx, req.params.id);
    ctx.grading.clearApplied(req.params.id);
    res.json({ ok: true, photo: ctx.photos.get(req.params.id) });
  });

  router.get('/photos/:id/grading/xmp', (req, res) => {
    const row = requirePhoto(ctx, req.params.id);
    const planId = typeof req.query.planId === 'string' ? req.query.planId : null;
    const plan = planId ? ctx.grading.getPlan(planId) : ctx.grading.getApplied(req.params.id);
    if (!plan || plan.photoId !== req.params.id) throw new HttpError(404, '调色方案不存在');
    const xml = buildXmpForPlan(plan, plan.styleName || row.filename, row.camera_look || 'auto');
    res.set('Content-Type', 'application/xml; charset=utf-8');
    res.set('Content-Disposition', 'attachment; filename="ai-photo-preset.xmp"');
    res.send(xml);
  });

  router.post('/photos/:id/grading/lightroom', async (req, res) => {
    const row = requirePhoto(ctx, req.params.id);
    const body = bodyRecord(req.body);
    const planId = typeof body.planId === 'string' ? body.planId : null;
    const plan = planId ? ctx.grading.getPlan(planId) : ctx.grading.getApplied(req.params.id);
    if (!plan || plan.photoId !== req.params.id) throw new HttpError(404, '调色方案不存在');
    const lightroom = ctx.settings.get().lightroom;
    if (!lightroom.version || !lightroom.presetDir) {
      throw new HttpError(409, '请先在设置中选择 Lightroom 版本并授权预设目录', {
        requiresLightroomSetup: true,
      });
    }
    const result = await installXmpPreset({
      plan,
      photoFilename: row.filename,
      presetDir: lightroom.presetDir,
      lightroomVersion: lightroom.version,
      lookMode: row.camera_look || 'auto',
    });
    res.json(result);
  });

  router.get('/photos/:id/crop/plans', (req, res) => {
    requirePhoto(ctx, req.params.id);
    res.json({
      plans: ctx.grading.listCropPlans(req.params.id),
      applied: ctx.grading.getAppliedCrop(req.params.id),
    });
  });

  router.post('/photos/:id/crop/plans', (req, res) => {
    requirePhoto(ctx, req.params.id);
    const body = bodyRecord(req.body);
    const rect = normalizeCropInput(body);
    const aspect = typeof body.aspect === 'string' && body.aspect.trim() ? body.aspect.trim().slice(0, 16) : '自定义';
    const reason = typeof body.reason === 'string' ? body.reason.trim().slice(0, 300) : '手动裁切';
    const plan = ctx.grading.createCropPlan({
      photoId: req.params.id,
      ...rect,
      aspect,
      reason,
      source: 'manual',
    });
    res.status(201).json({ plan });
  });

  router.post('/photos/:id/crop/apply', (req, res) => {
    requirePhoto(ctx, req.params.id);
    const body = bodyRecord(req.body);
    if (typeof body.planId !== 'string') throw new HttpError(400, 'planId 必须是字符串');
    const plan = ctx.grading.applyCrop(req.params.id, body.planId);
    res.json({ plan, photo: ctx.photos.get(req.params.id) });
  });

  router.delete('/photos/:id/crop/apply', (req, res) => {
    requirePhoto(ctx, req.params.id);
    ctx.grading.clearCrop(req.params.id);
    res.json({ ok: true, photo: ctx.photos.get(req.params.id) });
  });

  return router;
}
