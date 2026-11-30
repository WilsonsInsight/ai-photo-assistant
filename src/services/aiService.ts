import type Database from 'better-sqlite3';
import crypto from 'node:crypto';
import fs from 'node:fs';
import type { AiProvider } from '../ai/provider';
import { AiProviderError, createProvider, listOpenCodeModels } from '../ai/provider';
import { createDoubaoDesktopProvider, isDoubaoDebugPortUp } from '../ai/doubaoDesktop';
import { AiCache, aiCacheKey } from '../ai/cache';
import { makeContactSheet, prepareAiImage } from '../ai/imagePrep';
import {
  aiCaptionSchema,
  aiCropSchema,
  aiGradingSchema,
  aiScoreSchema,
  aiStyleTolerantSchema,
  aiTagsSchema,
  SCHEMA_DESCRIPTIONS,
  gradingParamsFromAi,
  normalizeAiStyleParams,
} from '../ai/schemas';
import {
  AI_PROMPT_VERSION,
  DOUBAO_DESKTOP_MODEL,
  type AiScore,
  type Caption,
  type CropPlan,
  type GradingPlan,
  type Photo,
  type ProviderId,
  type StyleRecommendation,
  type StyleRecommendationResult,
  type Tag,
  type TokenUsage,
} from '../domain/types';
import { validateCropRect } from '../image/renderCore';
import type { ExportRepository } from '../repositories/exportRepo';
import type { GradingRepository } from '../repositories/gradingRepo';
import type { PhotoRepository } from '../repositories/photoRepo';
import type { ScoreRepository } from '../repositories/scoreRepo';
import type { TagRepository } from '../repositories/tagRepo';
import type { SecretStore } from './secrets';
import type { SettingsStore } from './settingsStore';
import { providerSecretName } from './secrets';
import { canonicalJson, sha256String } from '../util/hash';
import type { AiSettings } from '../domain/types';

const SYSTEM_PROMPT =
  '你是严谨的摄影后期分析助手。只输出一个合法 JSON 对象，不要 Markdown 代码块、不要解释文字。' +
  '严格遵循用户给出的字段结构，不得增加未知字段。看不清或无法确定时要降低确定性，绝不编造照片内容。';

interface ProviderBundle {
  id: ProviderId;
  provider: AiProvider;
  model: string;
}

interface AiCallResult<T> {
  value: T;
  usage: TokenUsage;
  cached: boolean;
  provider: ProviderId;
  model: string;
}

function describeUsage(usage: TokenUsage | null): string {
  if (!usage || usage.source === 'unknown') return '未知';
  return `输入 ${usage.promptTokens ?? '未知'} / 输出 ${usage.completionTokens ?? '未知'} / 合计 ${usage.totalTokens ?? '未知'}`;
}

export class AiService {
  private readonly cache: AiCache;

  constructor(
    private readonly db: Database.Database,
    private readonly deps: {
      settings: SettingsStore;
      secrets: SecretStore;
      photos: PhotoRepository;
      scores: ScoreRepository;
      tags: TagRepository;
      grading: GradingRepository;
      exports: ExportRepository;
      providerOverride?: AiProvider;
    },
  ) {
    this.cache = new AiCache(db);
  }

  private async provider(): Promise<ProviderBundle> {
    if (this.deps.providerOverride) {
      const override = this.deps.providerOverride;
      return { id: override.id, provider: override, model: override.model };
    }
    const settings = this.deps.settings.get().ai;
    const id = settings.activeProvider;
    const config = settings.providers[id];
    if (id === 'doubao') {
      return {
        id,
        provider: createDoubaoDesktopProvider(config),
        model: DOUBAO_DESKTOP_MODEL,
      };
    }
    const apiKey = await this.deps.secrets.get(providerSecretName(id));
    if (!apiKey) {
      throw new AiProviderError('OpenCode Go 尚未配置 API Key，请在设置中填写', 'config');
    }
    return {
      id,
      provider: createProvider({
        id,
        settings: config,
        apiKey,
        maxRetries: settings.maxRetries,
      }),
      model: config.model,
    };
  }

  /** Non-invasive readiness check used by preflight and batch confirmation. */
  async providerAvailability(): Promise<{
    provider: ProviderId;
    model: string;
    kind: 'desktop' | 'http';
    ready: boolean;
    detail: string;
    concurrency: number;
  }> {
    if (this.deps.providerOverride) {
      return {
        provider: this.deps.providerOverride.id,
        model: this.deps.providerOverride.model,
        kind: 'http',
        ready: true,
        detail: '测试 Provider 注入',
        concurrency: 1,
      };
    }
    const settings = this.deps.settings.get().ai;
    const id = settings.activeProvider;
    const config = settings.providers[id];
    if (id === 'doubao') {
      const exePath = config.exePath?.trim() || '';
      const exists = Boolean(exePath && fs.existsSync(exePath));
      const portUp = await isDoubaoDebugPortUp(config.cdpPort || 9333);
      const autoRestart = config.autoRestart !== false;
      return {
        provider: id,
        model: DOUBAO_DESKTOP_MODEL,
        kind: 'desktop',
        ready: portUp || (exists && autoRestart),
        detail: portUp
          ? `豆包桌面版调试端口 ${config.cdpPort || 9333} 在线`
          : exists && autoRestart
            ? '豆包桌面版已安装，调用时会尝试启动/重启'
            : exists
              ? '豆包未在调试端口运行，且自动重启已关闭；请手动以调试端口启动豆包'
              : '豆包桌面版路径不存在，请在设置中修改',
        concurrency: 1,
      };
    }
    const hasKey = this.deps.secrets.has(providerSecretName('opencode'));
    return {
      provider: id,
      model: config.model,
      kind: 'http',
      ready: hasKey,
      detail: hasKey ? 'OpenCode Go API Key 已配置' : 'OpenCode Go 尚未配置 API Key',
      concurrency: Math.max(1, config.concurrency),
    };
  }

  async listModels(providerId?: ProviderId): Promise<{ provider: ProviderId; kind: 'desktop' | 'http'; models: string[]; current: string }> {
    if (this.deps.providerOverride) {
      return {
        provider: this.deps.providerOverride.id,
        kind: 'http',
        models: [this.deps.providerOverride.model],
        current: this.deps.providerOverride.model,
      };
    }
    const settings = this.deps.settings.get().ai;
    const id = providerId || settings.activeProvider;
    const config = settings.providers[id];
    if (id === 'doubao') {
      return {
        provider: id,
        kind: 'desktop',
        models: [DOUBAO_DESKTOP_MODEL],
        current: DOUBAO_DESKTOP_MODEL,
      };
    }
    const apiKey = await this.deps.secrets.get(providerSecretName('opencode'));
    if (!apiKey) throw new AiProviderError('OpenCode Go 尚未配置 API Key', 'config');
    const models = await listOpenCodeModels(config, apiKey);
    return { provider: id, kind: 'http', models, current: config.model };
  }

  private cacheBase(bundle: ProviderBundle, task: string, contentHash: string | null, paramsHash: string | null) {
    const settings = this.deps.settings.get().ai;
    const config = settings.providers[bundle.id];
    return {
      task,
      provider: bundle.id,
      model: bundle.model,
      endpoint:
        bundle.id === 'doubao'
          ? `desktop:${config.exePath || ''}:${config.cdpPort || 9333}`
          : config.baseUrl,
      promptVersion: AI_PROMPT_VERSION,
      contentHash,
      paramsHash,
    };
  }

  private recordError(photoId: string | null, task: string, bundle: ProviderBundle, error: unknown): void {
    const message = error instanceof Error ? error.message : String(error);
    this.deps.scores.recordError({
      photoId,
      task,
      provider: bundle.id,
      model: bundle.model,
      error: message,
    });
  }

  private async callValidated<T>(input: {
    bundle: ProviderBundle;
    task: string;
    photoId: string | null;
    contentHash: string | null;
    paramsHash: string | null;
    request: Parameters<AiProvider['completeJson']>[0];
    parse: (json: unknown) => T;
    force?: boolean;
  }): Promise<AiCallResult<T>> {
    const keyParts = this.cacheBase(input.bundle, input.task, input.contentHash, input.paramsHash);
    const key = aiCacheKey(keyParts);
    if (!input.force) {
      const cached = this.cache.get(key);
      if (cached) {
        try {
          return {
            value: input.parse(cached.json),
            usage: cached.usage || {
              promptTokens: null,
              completionTokens: null,
              totalTokens: null,
              costUsd: null,
              source: 'unknown',
            },
            cached: true,
            provider: input.bundle.id,
            model: input.bundle.model,
          };
        } catch {
          // Corrupt or old-schema cache entry: fall through to a real call.
        }
      }
    }
    try {
      const completion = await input.bundle.provider.completeJson(input.request);
      let value: T;
      try {
        value = input.parse(completion.json);
      } catch (error) {
        throw new AiProviderError(
          `AI 返回内容未通过字段校验: ${error instanceof Error ? error.message : String(error)}`,
          'response',
        );
      }
      this.cache.set({
        key,
        task: input.task,
        photoId: input.photoId,
        contentHash: input.contentHash,
        provider: input.bundle.id,
        model: input.bundle.model,
        paramsHash: input.paramsHash,
        json: value,
        usage: completion.usage,
      });
      return {
        value,
        usage: completion.usage,
        cached: false,
        provider: input.bundle.id,
        model: input.bundle.model,
      };
    } catch (error) {
      this.recordError(input.photoId, input.task, input.bundle, error);
      throw error;
    }
  }

  async aiScore(photoId: string, options: { force?: boolean; signal?: AbortSignal } = {}): Promise<AiScore> {
    const photo = this.requirePhoto(photoId);
    const bundle = await this.provider();
    const image = await prepareAiImage(photo.path);
    const tags = this.deps.tags.list(photoId).map((tag) => tag.name);
    const paramsHash = sha256String(canonicalJson({ tags: [...tags].sort() }));
    const userText = [
      `请为这张照片打分。照片尺寸（已按 EXIF 方向校正）：${image.width}x${image.height}。`,
      `已有标签：${tags.length ? tags.join('、') : '无'}。`,
      '评分维度：构图、主题表达、色彩、技术质量。score 为 1-10 的美学综合整数分。',
      '理由必须具体、简短，不夸大，不编造。',
      `只输出 JSON，结构如下：\n${SCHEMA_DESCRIPTIONS.score}`,
    ].join('\n');
    const result = await this.callValidated({
      bundle,
      task: 'score',
      photoId,
      contentHash: photo.contentHash,
      paramsHash,
      request: { system: SYSTEM_PROMPT, userText, image: image.buffer, imageMime: image.mime, signal: options.signal },
      parse: (json) => aiScoreSchema.parse(json),
      force: options.force,
    });
    this.deps.scores.upsertAi({
      photoId,
      score: result.value.score,
      reason: result.value.reason,
      dimensions: result.value.dimensions,
      provider: result.provider,
      model: result.model,
      promptVersion: AI_PROMPT_VERSION,
      contentHash: photo.contentHash,
      usage: result.usage,
    });
    const stored = this.deps.scores.getAi(photoId);
    if (!stored) throw new Error('AI 评分保存失败');
    stored.cached = result.cached;
    return stored;
  }

  async aiTags(
    photoId: string,
    options: { force?: boolean; signal?: AbortSignal } = {},
  ): Promise<{ tags: Tag[]; added: number; skipped: number; usage: TokenUsage; cached: boolean }> {
    const photo = this.requirePhoto(photoId);
    const bundle = await this.provider();
    const image = await prepareAiImage(photo.path);
    const userText = [
      '为这张照片生成中文标签。覆盖主题、场景、主体、天气、时间、色彩、构图中有意义的部分，不要凭空猜测。',
      '去除空白和重复，避免同义词无意义堆砌（例如不要同时给“落日”和“日落”）。',
      `只输出 JSON，结构如下：\n${SCHEMA_DESCRIPTIONS.tags}`,
    ].join('\n');
    const result = await this.callValidated({
      bundle,
      task: 'tags',
      photoId,
      contentHash: photo.contentHash,
      paramsHash: null,
      request: { system: SYSTEM_PROMPT, userText, image: image.buffer, imageMime: image.mime, signal: options.signal },
      parse: (json) => aiTagsSchema.parse(json),
      force: options.force,
    });
    let added = 0;
    let skipped = 0;
    for (const name of result.value.tags) {
      const outcome = this.deps.tags.add(photoId, name, 'ai');
      if (outcome.created) added += 1;
      else skipped += 1;
    }
    return {
      tags: this.deps.tags.list(photoId),
      added,
      skipped,
      usage: result.usage,
      cached: result.cached,
    };
  }

  async aiGrading(
    photoId: string,
    options: { force?: boolean; signal?: AbortSignal } = {},
  ): Promise<GradingPlan> {
    const photo = this.requirePhoto(photoId);
    const bundle = await this.provider();
    const image = await prepareAiImage(photo.path);
    const tags = this.deps.tags.list(photoId).map((tag) => tag.name);
    const paramsHash = sha256String(canonicalJson({ tags: [...tags].sort() }));
    const userText = [
      '为这张照片设计一套可执行的调色方案。根据实际画面决定参数，不需要调整的参数填 0。',
      '只能使用下面列出的字段，禁止曲线、HSL、局部蒙版或未知字段。数值必须在范围内。',
      `已有标签：${tags.length ? tags.join('、') : '无'}。`,
      `只输出 JSON，结构如下：\n${SCHEMA_DESCRIPTIONS.grading}`,
    ].join('\n');
    const result = await this.callValidated({
      bundle,
      task: 'grading',
      photoId,
      contentHash: photo.contentHash,
      paramsHash,
      request: { system: SYSTEM_PROMPT, userText, image: image.buffer, imageMime: image.mime, signal: options.signal },
      parse: (json) => aiGradingSchema.parse(json),
      force: options.force,
    });
    const plan = this.deps.grading.createPlan({
      photoId,
      params: gradingParamsFromAi(result.value.params),
      source: 'ai',
      styleReason: result.value.reason,
      provider: result.provider,
      model: result.model,
      contentHash: photo.contentHash,
      usage: result.usage,
    });
    return plan;
  }

  async aiCrop(
    photoId: string,
    options: { force?: boolean; signal?: AbortSignal } = {},
  ): Promise<CropPlan> {
    const photo = this.requirePhoto(photoId);
    const bundle = await this.provider();
    const image = await prepareAiImage(photo.path);
    const userText = [
      '为这张照片给出一个裁切建议。坐标必须基于完成 EXIF 方向校正后的画面，使用归一化比例：',
      'x、y 是裁切框左上角占整图宽高的比例，width、height 是占整图宽高的比例；x+width<=1，y+height<=1，width/height 至少 0.02。',
      '优先保留主体完整和视觉平衡，不要为了凑比例切掉关键内容。',
      `只输出 JSON，结构如下：\n${SCHEMA_DESCRIPTIONS.crop}`,
    ].join('\n');
    const result = await this.callValidated({
      bundle,
      task: 'crop',
      photoId,
      contentHash: photo.contentHash,
      paramsHash: null,
      request: { system: SYSTEM_PROMPT, userText, image: image.buffer, imageMime: image.mime, signal: options.signal },
      parse: (json) => aiCropSchema.parse(json),
      force: options.force,
    });
    const validated = validateCropRect({
      x: result.value.x,
      y: result.value.y,
      width: result.value.width,
      height: result.value.height,
    });
    if (!validated.ok) throw new Error(`AI 裁切方案无效: ${validated.error}`);
    return this.deps.grading.createCropPlan({
      photoId,
      ...validated.rect,
      aspect: result.value.aspect,
      reason: result.value.reason,
      confidence: result.value.confidence ?? null,
      source: 'ai',
      contentHash: photo.contentHash,
      usage: result.usage,
    });
  }

  async aiStyle(
    photoId: string,
    options: { force?: boolean; signal?: AbortSignal } = {},
  ): Promise<StyleRecommendationResult> {
    const photo = this.requirePhoto(photoId);
    const bundle = await this.provider();
    const image = await prepareAiImage(photo.path);
    const tags = this.deps.tags.list(photoId).map((tag) => tag.name);
    const paramsHash = sha256String(canonicalJson({ tags: [...tags].sort() }));
    const userText = [
      '判断这张照片的主题与视觉特征，推荐 1-3 个相近的摄影师或摄影风格，并说明匹配理由。',
      '不得声称与摄影师合作、授权或由其本人调色；无法确定主题时降低 certainty（0-1），不要编造画面内容。',
      '每个推荐都必须附带完整、可执行的调色参数，params 必须使用英文字段名，未调整的填 0。',
      'params 允许的键：exposure, contrast, highlights, shadows, whites, blacks, temperature, tint, vibrance, saturation, clarity, dehaze, sharpness, noiseReduction。',
      '不要使用中文键、texture、vignette、曲线、HSL 或蒙版字段。',
      `已有标签：${tags.length ? tags.join('、') : '无'}。`,
      `只输出 JSON，结构如下：\n${SCHEMA_DESCRIPTIONS.style}`,
    ].join('\n');
    const result = await this.callValidated({
      bundle,
      task: 'style_recommendation',
      photoId,
      contentHash: photo.contentHash,
      paramsHash,
      request: { system: SYSTEM_PROMPT, userText, image: image.buffer, imageMime: image.mime, signal: options.signal },
      parse: (json) => aiStyleTolerantSchema.parse(json),
      force: options.force,
    });
    const rawCertainty = result.value.certainty;
    const certainty =
      typeof rawCertainty === 'number'
        ? rawCertainty
        : typeof rawCertainty === 'string'
          ? Number(rawCertainty)
          : 0.5;
    if (!Number.isFinite(certainty) || certainty < 0 || certainty > 1) {
      throw new Error('AI 返回的 certainty 必须是 0～1 的数值');
    }
    const recommendations: StyleRecommendation[] = result.value.recommendations.map((item) => {
      const normalized = normalizeAiStyleParams(item.params);
      return {
        photographer: item.photographer,
        style: item.style,
        reason: item.reason,
        params: normalized.params,
        warnings: normalized.warnings,
      };
    });
    const allNeutral = recommendations.every((item) =>
      Object.values(item.params).every((value) => Math.abs(value) < 1e-6),
    );
    if (allNeutral) {
      throw new Error('AI 没有返回当前引擎可执行的调色参数（全部为 0 或仅含不支持字段）');
    }
    const id = crypto.randomUUID();
    const createdAt = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO style_recommendations (id, photo_id, theme, certainty, recommendations_json,
           provider, model, usage_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        photoId,
        result.value.theme,
        certainty,
        JSON.stringify(recommendations),
        result.provider,
        result.model,
        JSON.stringify(result.usage),
        createdAt,
      );
    return {
      id,
      photoId,
      theme: result.value.theme,
      certainty,
      recommendations,
      provider: result.provider,
      model: result.model,
      usage: result.usage,
      createdAt,
    };
  }

  async captionForExport(
    exportId: string,
    options: { force?: boolean; signal?: AbortSignal } = {},
  ): Promise<Caption> {
    const batch = this.deps.exports.get(exportId);
    if (!batch) throw new Error('导出批次不存在');
    const existing = this.deps.exports.getCaption(exportId);
    if (existing && existing.status === 'ready' && !options.force) return existing;
    if (existing && existing.edited && !options.force) return existing;
    const successful = this.deps.exports.successItems(exportId);
    if (successful.length === 0) throw new Error('没有成功导出的照片，不生成文案');
    this.deps.exports.createCaption(exportId);
    try {
      const bundle = await this.provider();
      const photos = this.deps.photos.getMany(successful.map((item) => item.photoId));
      const tagNames = new Set<string>();
      const styleNames: string[] = [];
      for (const photo of photos) {
        for (const tag of photo.tags) tagNames.add(tag.name);
        if (photo.appliedPlan) {
          styleNames.push(
            photo.appliedPlan.styleName ||
              `${photo.appliedPlan.source === 'manual' ? '手动调色' : 'AI 调色'}`,
          );
        }
      }
      const hashes = photos.map((photo) => photo.contentHash).sort();
      const paramsHash = sha256String(
        canonicalJson({
          tags: [...tagNames].sort(),
          plans: photos.map((photo) => photo.appliedPlan?.params ?? null),
          crops: photos.map((photo) =>
            photo.appliedCrop
              ? [photo.appliedCrop.x, photo.appliedCrop.y, photo.appliedCrop.width, photo.appliedCrop.height]
              : null,
          ),
          styles: styleNames,
        }),
      );
      const contact = await makeContactSheet(
        successful.map((item) => item.outputPath).filter((p): p is string => Boolean(p)),
      );
      const metadata = {
        photoCount: successful.length,
        tags: [...tagNames].slice(0, 20),
        styles: styleNames.slice(0, 8),
        themeHint: photos[0]?.appliedPlan?.styleName || null,
      };
      const userText = [
        '为这一组已导出的照片写一条朋友圈文案。',
        '要求：4-10 个汉字；不加引号、句号、感叹号、话题标签；不解释、不堆砌标签；可含蓄、有画面感。',
        `本组信息：${JSON.stringify(metadata)}`,
        `只输出 JSON，结构如下：\n${SCHEMA_DESCRIPTIONS.caption}`,
      ].join('\n');
      const result = await this.callValidated({
        bundle,
        task: 'caption',
        photoId: null,
        contentHash: hashes.length ? sha256String(hashes.join('|')) : exportId,
        paramsHash,
        request: {
          system: SYSTEM_PROMPT,
          userText,
          image: contact || undefined,
          imageMime: contact ? 'image/jpeg' : undefined,
          signal: options.signal,
          maxTokens: 200,
        },
        parse: (json) => aiCaptionSchema.parse(json),
        force: options.force,
      });
      const caption = result.value.caption
        .replace(/^["'“”‘’「」『』]+|["'“”‘’「」『』]+$/g, '')
        .replace(/\s+/g, '')
        .trim();
      const length = Array.from(caption).length;
      if (length < 2 || length > 16 || /[。！？!?；;，,]/.test(caption)) {
        throw new Error(`AI 文案不符合 4-10 字左右的短句要求（实际 ${length} 字）`);
      }
      this.deps.exports.setCaptionReady({
        exportId,
        text: caption,
        provider: result.provider,
        model: result.model,
        usage: result.usage,
      });
      return this.deps.exports.getCaption(exportId)!;
    } catch (error) {
      this.deps.exports.setCaptionError(exportId, (error as Error).message);
      throw error;
    }
  }

  usageLabel(usage: TokenUsage | null): string {
    return describeUsage(usage);
  }

  listStyleResults(photoId: string, limit = 20): StyleRecommendationResult[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM style_recommendations WHERE photo_id = ? ORDER BY created_at DESC LIMIT ?`,
      )
      .all(photoId, limit) as Array<{
      id: string;
      photo_id: string;
      theme: string;
      certainty: number;
      recommendations_json: string;
      provider: string;
      model: string;
      usage_json: string | null;
      created_at: string;
    }>;
    return rows.map((row) => ({
      id: row.id,
      photoId: row.photo_id,
      theme: row.theme,
      certainty: row.certainty,
      recommendations: JSON.parse(row.recommendations_json) as StyleRecommendation[],
      provider: row.provider,
      model: row.model,
      usage: row.usage_json ? (JSON.parse(row.usage_json) as TokenUsage) : null,
      createdAt: row.created_at,
    }));
  }

  applyStyleResult(input: {
    resultId: string;
    index: number;
    apply: boolean;
  }): GradingPlan {
    const row = this.db
      .prepare('SELECT * FROM style_recommendations WHERE id = ?')
      .get(input.resultId) as
      | {
          photo_id: string;
          recommendations_json: string;
          provider: string;
          model: string;
        }
      | undefined;
    if (!row) throw new Error('风格推荐结果不存在');
    const recommendations = JSON.parse(row.recommendations_json) as StyleRecommendation[];
    const choice = recommendations[input.index];
    if (!choice) throw new Error('风格推荐序号无效');
    const plan = this.deps.grading.createPlan({
      photoId: row.photo_id,
      params: choice.params,
      source: 'style',
      styleName: `${choice.photographer} · ${choice.style}`,
      styleReason: choice.reason,
      provider: row.provider,
      model: row.model,
    });
    if (input.apply) this.deps.grading.applyPlan(row.photo_id, plan.id);
    return plan;
  }

  private requirePhoto(photoId: string): Photo {
    const photo = this.deps.photos.get(photoId);
    if (!photo) throw new Error('照片不存在');
    if (!photo.missing) return photo;
    const row = this.deps.photos.getRow(photoId);
    if (!row) throw new Error('照片不存在');
    throw new Error(`原图缺失: ${row.path}`);
  }

  /** Exposed for diagnostics/tests; never returns key material. */
  describeProviders(): AiSettings {
    return this.deps.settings.get().ai;
  }
}
