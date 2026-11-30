import { z } from 'zod';

const thresholdSchema = z
  .object({
    blurVarianceMin: z.number().min(0).max(20000),
    edgeDensityMin: z.number().min(0).max(0.5),
    highlightClipMax: z.number().min(0).max(1),
    shadowClipMax: z.number().min(0).max(1),
    severeHighlightClipMax: z.number().min(0).max(1),
    severeShadowClipMax: z.number().min(0).max(1),
    meanLumaMin: z.number().min(0).max(1),
    meanLumaMax: z.number().min(0).max(1),
    contrastMin: z.number().min(0).max(1),
    colorCastMax: z.number().min(0).max(1),
    entropyMin: z.number().min(0).max(6),
    analysisMaxEdge: z.number().int().min(256).max(2048),
  })
  .strict();

const providerSchema = z
  .object({
    baseUrl: z.string().url(),
    model: z.string().min(1).max(200),
    timeoutMs: z.number().int().min(1000).max(600_000),
    concurrency: z.number().int().min(1).max(8),
    sessionId: z.string().min(1).max(200),
    exePath: z.string().min(1).max(1000),
    cdpPort: z.number().int().min(1).max(65535),
    autoRestart: z.boolean(),
  })
  .strict();

const credentialsSchema = z
  .object({
    opencode: z.string().max(500).optional(),
    doubao: z.string().max(500).optional(),
  })
  .strict();

export const settingsPatchSchema = z
  .object({
    localScore: thresholdSchema.partial().strict().optional(),
    ai: z
      .object({
        activeProvider: z.enum(['opencode', 'doubao']),
        maxRetries: z.number().int().min(0).max(3),
        providers: z
          .object({
            opencode: providerSchema.partial().strict(),
            doubao: providerSchema.partial().strict(),
          })
          .partial()
          .strict(),
      })
      .partial()
      .strict()
      .optional(),
    export: z
      .object({
        format: z.enum(['jpeg', 'png', 'webp']),
        quality: z.number().int().min(40).max(100),
        defaultDir: z.string().max(1000),
      })
      .partial()
      .strict()
      .optional(),
    lightroom: z
      .object({
        version: z.string().max(120),
        presetDir: z.string().max(1000),
      })
      .partial()
      .strict()
      .optional(),
    tasks: z
      .object({
        imageConcurrency: z.number().int().min(1).max(8),
        aiConcurrency: z.number().int().min(1).max(8),
      })
      .partial()
      .strict()
      .optional(),
    apiKeys: credentialsSchema.optional(),
    clearApiKeys: z.array(z.enum(['opencode', 'doubao'])).max(2).optional(),
  })
  .strict();

export type SettingsPatch = z.infer<typeof settingsPatchSchema>;
