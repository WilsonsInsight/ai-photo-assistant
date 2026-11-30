import type { AppContext } from '../context';
import { HttpError } from './errors';

export function bodyRecord(body: unknown): Record<string, unknown> {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new HttpError(400, '请求体必须是对象');
  }
  return body as Record<string, unknown>;
}

export function photoIds(body: unknown): string[] {
  const record = bodyRecord(body);
  const ids = record.photoIds;
  if (!Array.isArray(ids) || ids.length === 0 || !ids.every((id) => typeof id === 'string')) {
    throw new HttpError(400, 'photoIds 必须是非空字符串数组');
  }
  return [...new Set(ids as string[])];
}

export function requirePhotos(ctx: AppContext, ids: string[]): void {
  const missing = ids.filter((id) => !ctx.photos.getRow(id));
  if (missing.length > 0) throw new HttpError(404, `照片不存在: ${missing.join(', ')}`);
}
