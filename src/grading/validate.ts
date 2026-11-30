import { gradingParamsSchema, fillGradingParams } from '../ai/schemas';
import type { GradingParams } from '../domain/types';
import { validateCropRect } from '../image/renderCore';

export function normalizeGradingParams(input: unknown): GradingParams {
  if (!input || typeof input !== 'object') throw new Error('调色参数必须是对象');
  const parsed = gradingParamsSchema.parse(input);
  return fillGradingParams(parsed);
}

export function normalizeCropInput(input: unknown): { x: number; y: number; width: number; height: number } {
  if (!input || typeof input !== 'object') throw new Error('裁切参数必须是对象');
  const raw = input as Record<string, unknown>;
  const values = [raw.x, raw.y, raw.width, raw.height];
  if (!values.every((value) => typeof value === 'number' && Number.isFinite(value))) {
    throw new Error('裁切坐标必须是有限数值');
  }
  const validated = validateCropRect({
    x: raw.x as number,
    y: raw.y as number,
    width: raw.width as number,
    height: raw.height as number,
  });
  if (!validated.ok) throw new Error(validated.error);
  return validated.rect;
}
