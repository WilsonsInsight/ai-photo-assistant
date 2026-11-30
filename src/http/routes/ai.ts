import { Router } from 'express';
import type { AppContext } from '../../context';
import { HttpError } from '../errors';
import { bodyRecord } from '../body';

export function aiRoutes(ctx: AppContext): Router {
  const router = Router();

  router.get('/ai/models', async (req, res) => {
    const provider = req.query.provider;
    if (provider !== undefined && provider !== 'opencode' && provider !== 'doubao') {
      throw new HttpError(400, 'provider 参数无效');
    }
    const result = await ctx.ai.listModels(provider === 'opencode' || provider === 'doubao' ? provider : undefined);
    res.json(result);
  });

  router.post('/photos/:id/ai-score', async (req, res) => {
    const body = bodyRecordOrEmpty(req.body);
    const score = await ctx.ai.aiScore(req.params.id, { force: body.force === true });
    res.json(score);
  });

  router.post('/photos/:id/ai-tags', async (req, res) => {
    const body = bodyRecordOrEmpty(req.body);
    const result = await ctx.ai.aiTags(req.params.id, { force: body.force === true });
    res.json(result);
  });

  router.post('/photos/:id/ai-grading', async (req, res) => {
    const body = bodyRecordOrEmpty(req.body);
    const plan = await ctx.ai.aiGrading(req.params.id, { force: body.force === true });
    res.json({ plan });
  });

  router.post('/photos/:id/ai-crop', async (req, res) => {
    const body = bodyRecordOrEmpty(req.body);
    const plan = await ctx.ai.aiCrop(req.params.id, { force: body.force === true });
    res.json({ plan });
  });

  router.post('/photos/:id/style-recommend', async (req, res) => {
    const body = bodyRecordOrEmpty(req.body);
    const result = await ctx.ai.aiStyle(req.params.id, { force: body.force === true });
    res.json(result);
  });

  router.get('/photos/:id/style-recommendations', (req, res) => {
    if (!ctx.photos.getRow(req.params.id)) throw new HttpError(404, '照片不存在');
    res.json({ items: ctx.ai.listStyleResults(req.params.id) });
  });

  router.post('/style-recommendations/:resultId/apply', (req, res) => {
    const body = bodyRecord(req.body);
    const index = Number(body.index);
    if (!Number.isInteger(index) || index < 0) throw new HttpError(400, 'index 无效');
    const plan = ctx.ai.applyStyleResult({
      resultId: req.params.resultId,
      index,
      apply: body.apply === true,
    });
    res.json({ plan, applied: body.apply === true });
  });

  return router;
}

function bodyRecordOrEmpty(body: unknown): Record<string, unknown> {
  if (body === undefined || body === null) return {};
  return bodyRecord(body);
}
