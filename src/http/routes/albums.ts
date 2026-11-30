import { Router } from 'express';
import type { AppContext } from '../../context';
import { HttpError } from '../errors';
import { bodyRecord, photoIds, requirePhotos } from '../body';

export function albumRoutes(ctx: AppContext): Router {
  const router = Router();

  router.get('/albums', (_req, res) => {
    res.json({ items: ctx.albums.list() });
  });

  router.get('/albums/:id', (req, res) => {
    const album = ctx.albums.get(req.params.id);
    if (!album) throw new HttpError(404, '相册不存在');
    res.json(album);
  });

  router.post('/albums', (req, res) => {
    const body = bodyRecord(req.body);
    if (typeof body.name !== 'string' || !body.name.trim()) {
      throw new HttpError(400, '相册名称不能为空');
    }
    const album = ctx.albums.create(body.name);
    res.status(201).json(album);
  });

  router.patch('/albums/:id', (req, res) => {
    const body = bodyRecord(req.body);
    if (typeof body.name !== 'string' || !body.name.trim()) {
      throw new HttpError(400, '相册名称不能为空');
    }
    if (!ctx.albums.get(req.params.id)) throw new HttpError(404, '相册不存在');
    res.json(ctx.albums.rename(req.params.id, body.name));
  });

  router.delete('/albums/:id', (req, res) => {
    if (!ctx.albums.get(req.params.id)) throw new HttpError(404, '相册不存在');
    ctx.albums.delete(req.params.id);
    res.json({ ok: true });
  });

  router.post('/albums/:id/photos', (req, res) => {
    if (!ctx.albums.get(req.params.id)) throw new HttpError(404, '相册不存在');
    const ids = photoIds(req.body);
    requirePhotos(ctx, ids);
    const added = ctx.albums.addPhotos(req.params.id, ids);
    res.json({ added, album: ctx.albums.get(req.params.id) });
  });

  router.post('/albums/:id/photos/remove', (req, res) => {
    if (!ctx.albums.get(req.params.id)) throw new HttpError(404, '相册不存在');
    const ids = photoIds(req.body);
    const removed = ctx.albums.removePhotos(req.params.id, ids);
    res.json({ removed, album: ctx.albums.get(req.params.id) });
  });

  return router;
}
