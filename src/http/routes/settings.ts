import { Router } from 'express';
import fs from 'node:fs';
import sharp from 'sharp';
import type { AppContext } from '../../context';
import { RAW_EXTENSIONS } from '../../config';
import { AI_PROMPT_VERSION, DOUBAO_DESKTOP_MODEL, GRADING_SCHEMA_VERSION, LOCAL_ALGORITHM_VERSION } from '../../domain/types';
import { settingsPatchSchema } from '../settingsSchema';
import { HttpError } from '../errors';
import { providerSecretName } from '../../services/secrets';
import { pickDirectory, detectDoubaoExe } from '../../services/systemDialog';

function publicSettings(ctx: AppContext) {
  const settings = ctx.settings.get();
  const opencodeKey = ctx.secrets.has(providerSecretName('opencode'));
  const doubaoExe = settings.ai.providers.doubao.exePath || '';
  const doubaoAvailable = Boolean(doubaoExe && fs.existsSync(doubaoExe));
  return {
    ...settings,
    ai: {
      ...settings.ai,
      providers: {
        opencode: {
          ...settings.ai.providers.opencode,
          provider: 'opencode',
          kind: 'http',
          ready: opencodeKey,
          apiKeyConfigured: opencodeKey,
        },
        doubao: {
          ...settings.ai.providers.doubao,
          model: DOUBAO_DESKTOP_MODEL,
          provider: 'doubao',
          kind: 'desktop',
          ready: doubaoAvailable,
          apiKeyConfigured: false,
          desktopReady: doubaoAvailable,
        },
      },
    },
    thresholdHash: ctx.settings.thresholdHash(),
  };
}

export function settingsRoutes(ctx: AppContext): Router {
  const router = Router();

  router.get('/settings', (_req, res) => {
    res.json(publicSettings(ctx));
  });

  router.put('/settings', async (req, res) => {
    const patch = settingsPatchSchema.parse(req.body);
    if (patch.apiKeys?.opencode && patch.apiKeys.opencode.trim()) {
      await ctx.secrets.set(providerSecretName('opencode'), patch.apiKeys.opencode.trim());
    }
    if (patch.clearApiKeys?.includes('opencode')) {
      ctx.secrets.delete(providerSecretName('opencode'));
    }
    const { apiKeys: _apiKeys, clearApiKeys: _clear, ...settingsPatch } = patch;
    const current = ctx.settings.get();
    const next = ctx.settings.update(settingsPatch);
    if (next.localScore.meanLumaMin >= next.localScore.meanLumaMax) {
      ctx.settings.save(current);
      throw new HttpError(400, 'meanLumaMin 必须小于 meanLumaMax');
    }
    if (next.localScore.severeHighlightClipMax < next.localScore.highlightClipMax) {
      ctx.settings.save(current);
      throw new HttpError(400, 'severeHighlightClipMax 不应小于 highlightClipMax');
    }
    if (next.localScore.severeShadowClipMax < next.localScore.shadowClipMax) {
      ctx.settings.save(current);
      throw new HttpError(400, 'severeShadowClipMax 不应小于 shadowClipMax');
    }
    res.json(publicSettings(ctx));
  });

  router.get('/system/pick-directory', async (req, res) => {
    const purpose = typeof req.query.purpose === 'string' ? req.query.purpose : 'import';
    if (!['import', 'export', 'lightroom', 'preset'].includes(purpose)) {
      throw new HttpError(400, 'purpose 参数无效');
    }
    const directory = await pickDirectory(purpose);
    res.json({ directory });
  });

  router.get('/system/detect-doubao', async (_req, res) => {
    const exePath = await detectDoubaoExe();
    res.json({ exePath });
  });

  router.get('/system/status', async (_req, res) => {
    const counts = ctx.db
      .prepare(
        `SELECT COUNT(*) AS all_count,
           SUM(CASE WHEN missing = 1 THEN 1 ELSE 0 END) AS missing,
           SUM(CASE WHEN colored = 1 THEN 1 ELSE 0 END) AS colored
         FROM photos`,
      )
      .get() as { all_count: number; missing: number | null; colored: number | null };
    const settings = ctx.settings.get();
    const availability = await ctx.ai.providerAvailability();
    res.json({
      ok: true,
      platform: process.platform,
      node: process.version,
      sharp: sharp.versions.vips,
      dataDir: ctx.dataDir,
      photoCounts: {
        all: counts.all_count || 0,
        missing: counts.missing || 0,
        colored: counts.colored || 0,
      },
      versions: {
        localAlgorithm: LOCAL_ALGORITHM_VERSION,
        gradingSchema: GRADING_SCHEMA_VERSION,
        aiPrompt: AI_PROMPT_VERSION,
      },
      ai: {
        activeProvider: availability.provider,
        model: availability.model,
        kind: availability.kind,
        ready: availability.ready,
        detail: availability.detail,
        apiKeyConfigured: availability.ready,
      },
      lightroom: {
        version: settings.lightroom.version,
        presetDir: settings.lightroom.presetDir,
      },
      capabilities: {
        supportedInput: ['jpg', 'jpeg', 'png', 'webp', 'tif', 'tiff'],
        rawInput: Object.keys(RAW_EXTENSIONS).map((ext) => ext.slice(1)),
        rawDecoding: true,
        rawDecoder: 'FlashRaw 0.4.0 (WASM)',
        output: ['jpeg', 'png', 'webp'],
        outputColorSpace: 'sRGB',
      },
    });
  });

  return router;
}
