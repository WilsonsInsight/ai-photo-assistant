import { z } from 'zod';
import {
  GRADING_PARAM_RANGES,
  type GradingParams,
} from '../domain/types';

const range = (key: keyof GradingParams) => {
  const [min, max] = GRADING_PARAM_RANGES[key];
  return z.number().min(min).max(max);
};

export const gradingParamsSchema = z
  .object({
    exposure: range('exposure').optional(),
    contrast: range('contrast').optional(),
    highlights: range('highlights').optional(),
    shadows: range('shadows').optional(),
    whites: range('whites').optional(),
    blacks: range('blacks').optional(),
    temperature: range('temperature').optional(),
    tint: range('tint').optional(),
    vibrance: range('vibrance').optional(),
    saturation: range('saturation').optional(),
    clarity: range('clarity').optional(),
    dehaze: range('dehaze').optional(),
    sharpness: range('sharpness').optional(),
    noiseReduction: range('noiseReduction').optional(),
  })
  .strict();

export const aiScoreSchema = z
  .object({
    score: z.number().int().min(1).max(10),
    reason: z.string().trim().min(1).max(300),
    dimensions: z
      .object({
        composition: z.number().int().min(1).max(10).optional(),
        theme: z.number().int().min(1).max(10).optional(),
        color: z.number().int().min(1).max(10).optional(),
        technical: z.number().int().min(1).max(10).optional(),
      })
      .strict()
      .optional()
      .default({}),
  })
  .strict();

export const aiTagsSchema = z
  .object({
    tags: z.array(z.string().trim().min(1).max(40)).min(1).max(30),
  })
  .strict();

export const aiCaptionSchema = z
  .object({
    caption: z.string().trim().min(1).max(80),
  })
  .strict();

export const aiGradingSchema = z
  .object({
    params: gradingParamsSchema,
    reason: z.string().trim().min(1).max(300),
  })
  .strict();

export const aiCropSchema = z
  .object({
    x: z.number().min(0).max(1),
    y: z.number().min(0).max(1),
    width: z.number().min(0.02).max(1),
    height: z.number().min(0.02).max(1),
    aspect: z.string().trim().min(1).max(16),
    reason: z.string().trim().min(1).max(300),
    confidence: z.number().min(0).max(1).optional(),
  })
  .strict();

const numericLikeSchema = z.union([z.number(), z.string().trim().min(1).max(40)]);

const tolerantStyleItemSchema = z
  .object({
    photographer: z.string().trim().min(1).max(80),
    style: z.string().trim().min(1).max(120),
    reason: z.string().trim().min(1).max(600),
    params: z.record(z.string(), z.unknown()),
  })
  .strict();

export const aiStyleTolerantSchema = z
  .object({
    theme: z.string().trim().min(1).max(80),
    certainty: numericLikeSchema.optional(),
    recommendations: z.array(tolerantStyleItemSchema).min(1).max(5),
  })
  .strict();

export type AiStyleTolerantOutput = z.infer<typeof aiStyleTolerantSchema>;

const PARAM_ALIASES: Record<string, keyof GradingParams | '__texture' | '__vignette'> = {
  exposure: 'exposure',
  曝光: 'exposure',
  曝光度: 'exposure',
  contrast: 'contrast',
  对比度: 'contrast',
  highlights: 'highlights',
  高光: 'highlights',
  高光色阶: 'highlights',
  shadows: 'shadows',
  阴影: 'shadows',
  whites: 'whites',
  white: 'whites',
  白色: 'whites',
  白色色阶: 'whites',
  白阶: 'whites',
  blacks: 'blacks',
  black: 'blacks',
  黑色: 'blacks',
  黑色色阶: 'blacks',
  黑阶: 'blacks',
  temperature: 'temperature',
  temp: 'temperature',
  色温: 'temperature',
  tint: 'tint',
  色调: 'tint',
  vibrance: 'vibrance',
  自然饱和度: 'vibrance',
  saturation: 'saturation',
  饱和度: 'saturation',
  clarity: 'clarity',
  清晰度: 'clarity',
  dehaze: 'dehaze',
  去朦胧: 'dehaze',
  去雾: 'dehaze',
  sharpness: 'sharpness',
  锐化: 'sharpness',
  锐度: 'sharpness',
  noisereduction: 'noiseReduction',
  降噪: 'noiseReduction',
  明度降噪: 'noiseReduction',
  降噪明度: 'noiseReduction',
  texture: '__texture',
  纹理: '__texture',
  vignette: '__vignette',
  晕影: '__vignette',
  暗角: '__vignette',
};

function coerceNumber(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim()) {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

/**
 * Real providers sometimes return Chinese parameter names or Lightroom-only fields
 * (texture/vignette). Map aliases, clamp with explicit warnings, and never silently
 * apply an unsupported field. Unknown keys are reported to the UI.
 */
export function normalizeAiStyleParams(raw: Record<string, unknown>): {
  params: GradingParams;
  warnings: string[];
} {
  const partial: Partial<GradingParams> = {};
  const warnings: string[] = [];
  const seen = new Set<keyof GradingParams>();
  const deferred: Array<[string, unknown, string]> = [];

  for (const [rawKey, rawValue] of Object.entries(raw)) {
    const normalizedKey = rawKey.trim().toLowerCase().replace(/[\s_-]+/g, '');
    const alias = PARAM_ALIASES[normalizedKey];
    if (!alias) {
      warnings.push(`AI 返回了当前引擎不支持的字段「${rawKey}」，未应用`);
      continue;
    }
    if (alias === '__texture' || alias === '__vignette') {
      deferred.push([rawKey, rawValue, alias]);
      continue;
    }
    const value = coerceNumber(rawValue);
    if (value === null) {
      warnings.push(`字段「${rawKey}」不是有效数值，未应用`);
      continue;
    }
    if (seen.has(alias)) {
      warnings.push(`字段「${rawKey}」重复，保留先前的值`);
      continue;
    }
    const [min, max] = GRADING_PARAM_RANGES[alias];
    const clamped = Math.max(min, Math.min(max, value));
    if (clamped !== value) {
      warnings.push(`字段「${rawKey}」超出 ${min}..${max}，已夹到 ${clamped}`);
    }
    partial[alias] = clamped;
    seen.add(alias);
  }

  for (const [rawKey, rawValue, alias] of deferred) {
    if (alias === '__vignette') {
      warnings.push(
        rawKey === '晕影' || rawKey === '暗角'
          ? `AI 返回了当前引擎不支持的「${rawKey}」，未应用`
          : `AI 返回了当前引擎不支持的「${rawKey}」（晕影），未应用`,
      );
      continue;
    }
    const value = coerceNumber(rawValue);
    if (value === null) {
      warnings.push(`字段「${rawKey}」不是有效数值，未应用`);
      continue;
    }
    if (seen.has('clarity')) {
      warnings.push(`「${rawKey}」未直接支持，清晰度已单独提供，纹理值未应用`);
      continue;
    }
    const [min, max] = GRADING_PARAM_RANGES.clarity;
    const clamped = Math.max(min, Math.min(max, value));
    partial.clarity = clamped;
    seen.add('clarity');
    warnings.push(`「${rawKey}」按「清晰度」近似执行（当前引擎不单独提供纹理参数）`);
    if (clamped !== value) warnings.push(`纹理值超出 ${min}..${max}，已夹到 ${clamped}`);
  }

  return { params: fillGradingParams(partial), warnings };
}

export type AiScoreOutput = z.infer<typeof aiScoreSchema>;
export type AiGradingOutput = z.infer<typeof aiGradingSchema>;
export type AiCropOutput = z.infer<typeof aiCropSchema>;
export type AiStyleOutput = AiStyleTolerantOutput;

export function fillGradingParams(partial: Partial<GradingParams>): GradingParams {
  return {
    exposure: partial.exposure ?? 0,
    contrast: partial.contrast ?? 0,
    highlights: partial.highlights ?? 0,
    shadows: partial.shadows ?? 0,
    whites: partial.whites ?? 0,
    blacks: partial.blacks ?? 0,
    temperature: partial.temperature ?? 0,
    tint: partial.tint ?? 0,
    vibrance: partial.vibrance ?? 0,
    saturation: partial.saturation ?? 0,
    clarity: partial.clarity ?? 0,
    dehaze: partial.dehaze ?? 0,
    sharpness: partial.sharpness ?? 0,
    noiseReduction: partial.noiseReduction ?? 0,
  };
}

/** Extracts the first balanced JSON object, tolerating markdown fences and prose. */
export function parseAiJson(text: string): unknown {
  const trimmed = text.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : trimmed;
  const start = candidate.indexOf('{');
  if (start < 0) throw new Error('AI 返回内容不含 JSON 对象');
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < candidate.length; i += 1) {
    const char = candidate[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (char === '\\') escaped = true;
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') inString = true;
    else if (char === '{') depth += 1;
    else if (char === '}') {
      depth -= 1;
      if (depth === 0) {
        const json = candidate.slice(start, i + 1);
        try {
          return JSON.parse(json);
        } catch (error) {
          throw new Error(`AI 返回的 JSON 无法解析: ${(error as Error).message}`);
        }
      }
    }
  }
  throw new Error('AI 返回的 JSON 不完整');
}

export const SCHEMA_DESCRIPTIONS = {
  score: `{
  "score": 1-10 的整数,
  "reason": "不超过 100 字的简短理由",
  "dimensions": {
    "composition": 1-10 的整数,
    "theme": 1-10 的整数,
    "color": 1-10 的整数,
    "technical": 1-10 的整数
  }
}`,
  tags: `{
  "tags": ["中文标签", "..."] // 5-12 个，不要同义词重复
}`,
  caption: `{
  "caption": "4-10 个汉字，不加引号、不加标点、不解释"
}`,
  grading: `{
  "params": {
    "exposure": -2..2,
    "contrast": -100..100,
    "highlights": -100..100,
    "shadows": -100..100,
    "whites": -100..100,
    "blacks": -100..100,
    "temperature": -100..100,
    "tint": -100..100,
    "vibrance": -100..100,
    "saturation": -100..100,
    "clarity": -100..100,
    "dehaze": -100..100,
    "sharpness": 0..100,
    "noiseReduction": 0..100
  },
  "reason": "不超过 100 字的调色思路"
}`,
  crop: `{
  "x": 0..1, "y": 0..1, "width": 0.02..1, "height": 0.02..1,
  "aspect": "如 3:2 / 4:5 / 1:1",
  "reason": "不超过 100 字的裁切理由",
  "confidence": 0..1
}`,
  style: `{
  "theme": "照片主题",
  "certainty": 0..1,
  "recommendations": [
    {
      "photographer": "摄影师或风格名称",
      "style": "风格描述",
      "reason": "匹配理由",
      "params": {
        "exposure": -2..2, "contrast": -100..100, "highlights": -100..100,
        "shadows": -100..100, "whites": -100..100, "blacks": -100..100,
        "temperature": -100..100, "tint": -100..100, "vibrance": -100..100,
        "saturation": -100..100, "clarity": -100..100, "dehaze": -100..100,
        "sharpness": 0..100, "noiseReduction": 0..100
      }
    }
  ]
}`,
};

export function gradingParamsFromAi(raw: z.infer<typeof gradingParamsSchema>): GradingParams {
  return fillGradingParams(raw);
}
