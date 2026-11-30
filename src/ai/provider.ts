import type { ProviderId, ProviderSettings, TokenUsage } from '../domain/types';
import { parseAiJson } from './schemas';

export interface AiCompletionRequest {
  system: string;
  userText: string;
  image?: Buffer;
  imageMime?: string;
  signal?: AbortSignal;
  maxTokens?: number;
}

export interface AiCompletionResult {
  json: unknown;
  usage: TokenUsage;
  rawText: string;
}

export interface AiProvider {
  readonly id: ProviderId;
  readonly model: string;
  readonly settings: ProviderSettings;
  completeJson(request: AiCompletionRequest): Promise<AiCompletionResult>;
}

export class AiProviderError extends Error {
  constructor(
    message: string,
    readonly kind: 'http' | 'timeout' | 'network' | 'response' | 'cancelled' | 'config' | 'desktop',
    readonly status?: number,
    readonly retryable = false,
  ) {
    super(message);
    this.name = 'AiProviderError';
  }
}

function asNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

export function normalizeUsage(raw: unknown): TokenUsage {
  if (!raw || typeof raw !== 'object') {
    return {
      promptTokens: null,
      completionTokens: null,
      totalTokens: null,
      costUsd: null,
      source: 'unknown',
    };
  }
  const usage = raw as Record<string, unknown>;
  const opencode =
    usage.opencode && typeof usage.opencode === 'object'
      ? (usage.opencode as Record<string, unknown>)
      : null;
  const promptTokens =
    asNumber(usage.prompt_tokens) ??
    asNumber(usage.input_tokens) ??
    asNumber(opencode?.tokens && (opencode.tokens as Record<string, unknown>).input);
  const completionTokens =
    asNumber(usage.completion_tokens) ??
    asNumber(usage.output_tokens) ??
    asNumber(opencode?.tokens && (opencode.tokens as Record<string, unknown>).output);
  const totalTokens =
    asNumber(usage.total_tokens) ??
    (promptTokens !== null && completionTokens !== null ? promptTokens + completionTokens : null);
  const costUsd = asNumber(usage.cost) ?? asNumber(opencode?.cost) ?? asNumber(opencode?.list_cost);
  const hasTokens = promptTokens !== null || completionTokens !== null || totalTokens !== null;
  return {
    promptTokens,
    completionTokens,
    totalTokens,
    costUsd,
    source: hasTokens ? 'actual' : 'unknown',
    raw,
  };
}

function extractMessageText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (typeof part === 'string') return part;
        if (part && typeof part === 'object') {
          const record = part as Record<string, unknown>;
          if (typeof record.text === 'string') return record.text;
          if (typeof record.content === 'string') return record.content;
        }
        return '';
      })
      .join('');
  }
  return '';
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  const { promise, resolve, reject } = Promise.withResolvers<void>();
  const timer = setTimeout(resolve, ms);
  if (signal) {
    const onAbort = () => {
      clearTimeout(timer);
      reject(new AiProviderError('任务已取消', 'cancelled'));
    };
    signal.addEventListener('abort', onAbort, { once: true });
  }
  return promise;
}

export class OpenAiCompatibleProvider implements AiProvider {
  constructor(
    readonly id: ProviderId,
    readonly settings: ProviderSettings,
    private readonly apiKey: string,
    private readonly maxRetries: number,
  ) {}

  get model(): string {
    return this.settings.model;
  }

  protected normalizedBase(): string {
    const base = this.settings.baseUrl.trim().replace(/\/+$/, '');
    if (!base) throw new AiProviderError('Provider Base URL 未配置', 'config');
    return base;
  }

  /** Generic OpenAI-compatible Chat Completions endpoint. Adapters may override. */
  protected endpoint(): string {
    const base = this.normalizedBase();
    if (base.endsWith('/chat/completions')) return base;
    return `${base}/chat/completions`;
  }

  protected extraHeaders(): Record<string, string> {
    return {};
  }

  async completeJson(request: AiCompletionRequest): Promise<AiCompletionResult> {
    const endpoint = this.endpoint();
    const content: Array<Record<string, unknown>> = [{ type: 'text', text: request.userText }];
    if (request.image) {
      const mime = request.imageMime || 'image/jpeg';
      content.push({
        type: 'image_url',
        image_url: { url: `data:${mime};base64,${request.image.toString('base64')}` },
      });
    }
    const body = {
      model: this.settings.model,
      messages: [
        { role: 'system', content: request.system },
        { role: 'user', content },
      ],
      temperature: 0.2,
      max_tokens: request.maxTokens ?? 900,
      stream: false,
    };
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${this.apiKey}`,
      'User-Agent': 'ai-photo-assistant/1.0',
      ...this.extraHeaders(),
    };

    let lastError: Error | null = null;
    const attempts = Math.max(0, Math.min(this.maxRetries, 3)) + 1;
    for (let attempt = 0; attempt < attempts; attempt += 1) {
      if (request.signal?.aborted) throw new AiProviderError('任务已取消', 'cancelled');
      const timeoutController = new AbortController();
      const timeout = setTimeout(() => timeoutController.abort(), this.settings.timeoutMs);
      const signal = request.signal
        ? AbortSignal.any([request.signal, timeoutController.signal])
        : timeoutController.signal;
      let response: Response;
      try {
        response = await fetch(endpoint, {
          method: 'POST',
          headers,
          body: JSON.stringify(body),
          signal,
        });
      } catch (error) {
        clearTimeout(timeout);
        if (request.signal?.aborted) throw new AiProviderError('任务已取消', 'cancelled');
        if (timeoutController.signal.aborted) {
          throw new AiProviderError(`AI 请求超时（${this.settings.timeoutMs}ms）`, 'timeout');
        }
        lastError = new AiProviderError(`网络请求失败: ${(error as Error).message}`, 'network', undefined, true);
        if (attempt < attempts - 1) {
          await sleep(800 * 2 ** attempt, request.signal);
          continue;
        }
        throw lastError;
      }
      clearTimeout(timeout);
      const rawText = await response.text();
      if (!response.ok) {
        const retryable = response.status === 429 || response.status >= 500;
        const detail = rawText
          .replace(/\s+/g, ' ')
          .split(this.apiKey)
          .join('[REDACTED]')
          .slice(0, 500);
        lastError = new AiProviderError(
          `AI 服务返回 HTTP ${response.status}: ${detail || '无响应体'}`,
          'http',
          response.status,
          retryable,
        );
        if (retryable && attempt < attempts - 1) {
          const retryAfter = Number(response.headers.get('retry-after'));
          const waitMs = Number.isFinite(retryAfter) && retryAfter > 0
            ? Math.min(retryAfter * 1000, 10_000)
            : 800 * 2 ** attempt;
          await sleep(waitMs, request.signal);
          continue;
        }
        throw lastError;
      }
      let payload: Record<string, unknown>;
      try {
        payload = JSON.parse(rawText) as Record<string, unknown>;
      } catch {
        throw new AiProviderError('AI 服务响应不是合法 JSON', 'response');
      }
      const choices = payload.choices;
      if (!Array.isArray(choices) || choices.length === 0) {
        throw new AiProviderError('AI 响应缺少 choices', 'response');
      }
      const first = choices[0] as Record<string, unknown>;
      const message = (first.message || {}) as Record<string, unknown>;
      const text = extractMessageText(message.content).trim();
      if (!text) throw new AiProviderError('AI 响应内容为空', 'response');
      let json: unknown;
      try {
        json = parseAiJson(text);
      } catch (error) {
        throw new AiProviderError((error as Error).message, 'response');
      }
      return {
        json,
        usage: normalizeUsage(payload.usage),
        rawText,
      };
    }
    throw lastError || new AiProviderError('AI 请求失败', 'network');
  }
}

export class OpenCodeGoProvider extends OpenAiCompatibleProvider {
  constructor(settings: ProviderSettings, apiKey: string, maxRetries: number) {
    super('opencode', settings, apiKey, maxRetries);
  }

  protected override endpoint(): string {
    const base = this.normalizedBase();
    if (base.endsWith('/chat/completions')) return base;
    if (base.endsWith('/v1')) return `${base}/chat/completions`;
    return `${base}/openai/v1/chat/completions`;
  }

  protected override extraHeaders(): Record<string, string> {
    return { 'x-opencode-session': this.settings.sessionId || 'ai-photo-assistant-local' };
  }
}

function openCodeModelsUrl(baseUrl: string): string {
  const base = baseUrl.trim().replace(/\/+$/, '');
  if (!base) throw new AiProviderError('OpenCode Go Base URL 未配置', 'config');
  if (base.endsWith('/chat/completions')) return base.replace(/\/chat\/completions$/, '/models');
  if (base.endsWith('/v1')) return `${base}/models`;
  return `${base}/v1/models`;
}

export async function listOpenCodeModels(
  settings: ProviderSettings,
  apiKey: string,
  signal?: AbortSignal,
): Promise<string[]> {
  if (!apiKey) throw new AiProviderError('OpenCode Go 尚未配置 API Key', 'config');
  const url = openCodeModelsUrl(settings.baseUrl);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.min(30_000, settings.timeoutMs || 30_000));
  const combined = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
  try {
    const response = await fetch(url, {
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'User-Agent': 'ai-photo-assistant/1.0',
        'x-opencode-session': settings.sessionId || 'ai-photo-assistant-local',
      },
      signal: combined,
    });
    const text = await response.text();
    if (!response.ok) {
      const detail = text
        .replace(/\s+/g, ' ')
        .split(apiKey)
        .join('[REDACTED]')
        .slice(0, 300);
      throw new AiProviderError(
        `获取 OpenCode 模型列表失败 HTTP ${response.status}: ${detail}`,
        'http',
        response.status,
      );
    }
    let payload: unknown;
    try {
      payload = JSON.parse(text);
    } catch {
      throw new AiProviderError('OpenCode 模型列表不是合法 JSON', 'response');
    }
    const record = payload && typeof payload === 'object' ? (payload as Record<string, unknown>) : {};
    const rawList = Array.isArray(record.data)
      ? record.data
      : Array.isArray(record.models)
        ? record.models
        : [];
    const ids = rawList
      .map((item) => {
        if (typeof item === 'string') return item;
        if (item && typeof item === 'object') {
          const value = (item as Record<string, unknown>).id;
          return typeof value === 'string' ? value : null;
        }
        return null;
      })
      .filter((id): id is string => Boolean(id));
    return [...new Set(ids)].sort((a, b) => a.localeCompare(b));
  } catch (error) {
    if (error instanceof AiProviderError) throw error;
    if (signal?.aborted) throw new AiProviderError('任务已取消', 'cancelled');
    if (controller.signal.aborted) throw new AiProviderError('获取 OpenCode 模型列表超时', 'timeout');
    throw new AiProviderError(`获取 OpenCode 模型列表失败: ${(error as Error).message}`, 'network');
  } finally {
    clearTimeout(timer);
  }
}

export function createProvider(input: {
  id: ProviderId;
  settings: ProviderSettings;
  apiKey: string;
  maxRetries: number;
}): AiProvider {
  if (input.id !== 'opencode') {
    throw new AiProviderError('豆包使用桌面版适配器，不通过 HTTP Provider 创建', 'config');
  }
  if (!input.apiKey) {
    throw new AiProviderError('尚未配置 API Key', 'config');
  }
  if (!input.settings.model.trim()) {
    throw new AiProviderError('尚未配置模型名称', 'config');
  }
  return new OpenCodeGoProvider(input.settings, input.apiKey, input.maxRetries);
}
