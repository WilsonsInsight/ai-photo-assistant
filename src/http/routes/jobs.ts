import { Router } from 'express';
import type { Request, Response } from 'express';
import type { AppContext } from '../../context';
import { HttpError } from '../errors';
import { bodyRecord, photoIds, requirePhotos } from '../body';

export function jobRoutes(ctx: AppContext): Router {
  const router = Router();

  router.get('/ai/preflight', async (req, res) => {
    const availability = await ctx.ai.providerAvailability();
    const count = Math.max(0, Number(req.query.count) || 0);
    res.json({
      provider: availability.provider,
      model: availability.model,
      kind: availability.kind,
      ready: availability.ready,
      detail: availability.detail,
      apiKeyConfigured: availability.ready,
      concurrency: availability.concurrency,
      maxRetries: ctx.settings.get().ai.maxRetries,
      photoCount: count,
      note:
        availability.kind === 'desktop'
          ? '将通过本机豆包桌面版逐张对话分析；桌面版只有一条会话通道，批量会串行执行。已发出的对话无法撤回，取消只停止后续照片。'
          : '确认后将发送付费 AI 请求；取消只能停止后续本地排队任务，已发出的请求无法撤回。',
    });
  });

  router.post('/jobs/local-score', (req, res) => {
    const body = bodyRecord(req.body);
    const ids = photoIds(body);
    requirePhotos(ctx, ids);
    const force = body.force === true;
    const settings = ctx.settings.get();
    const job = ctx.jobs.start({
      type: 'local-score',
      photoIds: ids,
      options: { force, algorithm: 'local-score-v1' },
      concurrency: settings.tasks.imageConcurrency,
      runner: async (photoId, context) => {
        if (!photoId) throw new Error('缺少照片 ID');
        const score = await ctx.localScoring.scoreOne(photoId, {
          force,
          signal: context.signal,
        });
        return { score: score.score, stale: false };
      },
    });
    res.status(202).json({ job });
  });

  const startAiJob = async (req: Request, res: Response, task: 'ai-score' | 'ai-tags'): Promise<void> => {
    const body = bodyRecord(req.body);
    const ids = photoIds(body);
    requirePhotos(ctx, ids);
    const ai = ctx.settings.get().ai;
    const availability = await ctx.ai.providerAvailability();
    if (!availability.ready) throw new HttpError(400, availability.detail);
    const provider = availability.provider;
    const model = availability.model;
    if (ids.length > 1 && body.confirm !== true) {
      res.status(428).json({
        requiresConfirmation: true,
        photoCount: ids.length,
        provider,
        model,
        kind: availability.kind,
        detail: availability.detail,
        concurrency: availability.concurrency,
        message: '批量 AI 操作需要确认照片数量、Provider 与模型',
      });
      return;
    }
    const force = body.force === true;
    const job = ctx.jobs.start({
      type: task,
      photoIds: ids,
      options: {
        provider,
        model,
        kind: availability.kind,
        photoCount: ids.length,
        confirmed: ids.length <= 1 || body.confirm === true,
        force,
      },
      concurrency: Math.max(1, Math.min(availability.concurrency, ctx.settings.get().tasks.aiConcurrency)),
      runner: async (photoId, context) => {
        if (!photoId) throw new Error('缺少照片 ID');
        if (task === 'ai-score') {
          const result = await ctx.ai.aiScore(photoId, { force, signal: context.signal });
          return {
            score: result.score,
            reason: result.reason,
            usage: result.usage,
            cached: result.cached ?? false,
            provider: result.provider,
            model: result.model,
          };
        }
        const result = await ctx.ai.aiTags(photoId, { force, signal: context.signal });
        return {
          added: result.added,
          skipped: result.skipped,
          usage: result.usage,
          cached: result.cached,
        };
      },
    });
    res.status(202).json({ job });
  };

  router.post('/jobs/ai-score', (req, res) => startAiJob(req, res, 'ai-score'));
  router.post('/jobs/ai-tags', (req, res) => startAiJob(req, res, 'ai-tags'));

  router.get('/jobs', (_req, res) => {
    res.json({ items: ctx.jobs.listRecent(30) });
  });

  router.get('/jobs/:id', (req, res) => {
    const job = ctx.jobs.get(req.params.id);
    if (!job) throw new HttpError(404, '任务不存在');
    res.json(job);
  });

  router.post('/jobs/:id/cancel', (req, res) => {
    const job = ctx.jobs.get(req.params.id);
    if (!job) throw new HttpError(404, '任务不存在');
    const cancelled = ctx.jobs.cancel(req.params.id);
    res.json({ cancelled, job: ctx.jobs.get(req.params.id) });
  });

  router.get('/jobs/:id/events', (req, res) => {
    const job = ctx.jobs.get(req.params.id);
    if (!job) throw new HttpError(404, '任务不存在');
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    let closed = false;
    const send = () => {
      if (closed) return;
      const current = ctx.jobs.get(req.params.id);
      if (!current) {
        res.write('event: error\ndata: {"error":"任务不存在"}\n\n');
        res.end();
        return;
      }
      res.write(`data: ${JSON.stringify(current)}\n\n`);
      if (['completed', 'failed', 'cancelled'].includes(current.status)) {
        closed = true;
        off();
        clearInterval(heartbeat);
        res.end();
      }
    };
    const off = ctx.jobs.onUpdate(req.params.id, send);
    const heartbeat = setInterval(() => {
      if (!closed) res.write(': ping\n\n');
    }, 15_000);
    req.on('close', () => {
      closed = true;
      off();
      clearInterval(heartbeat);
    });
    send();
  });

  return router;
}
