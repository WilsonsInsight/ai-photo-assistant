import { afterEach, describe, expect, it } from 'vitest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { once } from 'node:events';
import { createProvider, listOpenCodeModels, AiProviderError } from '../src/ai/provider';

interface Recorded {
  url: string;
  method: string;
  headers: http.IncomingHttpHeaders;
  body: Record<string, unknown>;
}

interface MockServer {
  port: number;
  requests: Recorded[];
  close: () => Promise<void>;
}

async function startMock(
  handler: (request: Recorded, index: number) => { status?: number; body: unknown; headers?: Record<string, string> },
): Promise<MockServer> {
  const requests: Recorded[] = [];
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
    });
    req.on('end', () => {
      let body: Record<string, unknown> = {};
      try {
        body = JSON.parse(raw) as Record<string, unknown>;
      } catch {
        body = { raw };
      }
      const recorded = { url: req.url || '', method: req.method || '', headers: req.headers, body };
      requests.push(recorded);
      const result = handler(recorded, requests.length - 1);
      res.writeHead(result.status ?? 200, {
        'Content-Type': 'application/json',
        ...(result.headers || {}),
      });
      res.end(typeof result.body === 'string' ? result.body : JSON.stringify(result.body));
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return {
    port: (server.address() as AddressInfo).port,
    requests,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
      }),
  };
}

const okBody = {
  choices: [{ message: { content: '{"score":8,"reason":"构图清晰"}' } }],
  usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120, cost: 0.0012 },
};

const baseSettings = (port: number) => ({
  baseUrl: `http://127.0.0.1:${port}`,
  model: 'claude-haiku-5-5',
  timeoutMs: 5000,
  concurrency: 1,
  sessionId: 'ses_test_123',
});

describe('OpenCode Go provider contracts', () => {
  let mock: MockServer | null = null;

  afterEach(async () => {
    if (mock) await mock.close();
    mock = null;
  });

  it('uses the documented OpenAI-compatible path and session header', async () => {
    mock = await startMock(() => ({ body: okBody }));
    const provider = createProvider({
      id: 'opencode',
      settings: baseSettings(mock.port),
      apiKey: 'oc_sk_test',
      maxRetries: 0,
    });
    const result = await provider.completeJson({
      system: 'system prompt',
      userText: 'analyze',
      image: Buffer.from('fake-image-bytes'),
      imageMime: 'image/jpeg',
    });
    expect(result.json).toEqual({ score: 8, reason: '构图清晰' });
    expect(result.usage.source).toBe('actual');
    expect(result.usage.totalTokens).toBe(120);
    expect(mock.requests).toHaveLength(1);
    const request = mock.requests[0];
    expect(request.url).toBe('/openai/v1/chat/completions');
    expect(request.headers.authorization).toBe('Bearer oc_sk_test');
    expect(request.headers['x-opencode-session']).toBe('ses_test_123');
    expect(request.body.model).toBe('claude-haiku-5-5');
    const messages = request.body.messages as Array<Record<string, unknown>>;
    expect(messages[0].role).toBe('system');
    const content = messages[1].content as Array<Record<string, unknown>>;
    expect(content[0].type).toBe('text');
    expect(content[1].type).toBe('image_url');
    const imageUrl = (content[1].image_url as { url: string }).url;
    expect(imageUrl.startsWith('data:image/jpeg;base64,')).toBe(true);
    expect(Buffer.from(imageUrl.split(',')[1], 'base64').toString()).toBe('fake-image-bytes');
  });

  it('lists selectable models from /v1/models with authentication', async () => {
    mock = await startMock(() => ({
      body: {
        data: [{ id: 'kimi-k3' }, { id: 'glm-5.3' }, { id: 'kimi-k3' }],
      },
    }));
    const models = await listOpenCodeModels(baseSettings(mock.port), 'oc_sk_test');
    expect(models).toEqual(['glm-5.3', 'kimi-k3']);
    const request = mock.requests[0];
    expect(request.url).toBe('/v1/models');
    expect(request.method).toBe('GET');
    expect(request.headers.authorization).toBe('Bearer oc_sk_test');
    expect(request.headers['x-opencode-session']).toBe('ses_test_123');
  });

  it('reports unknown usage instead of estimating tokens', async () => {
    mock = await startMock(() => ({ body: { choices: [{ message: { content: '{"score":8,"reason":"ok"}' } }] } }));
    const provider = createProvider({
      id: 'opencode',
      settings: baseSettings(mock.port),
      apiKey: 'k',
      maxRetries: 0,
    });
    const result = await provider.completeJson({ system: 's', userText: 'u' });
    expect(result.usage.source).toBe('unknown');
    expect(result.usage.promptTokens).toBeNull();
  });

  it('reads OpenCode nested usage and cost fields', async () => {
    mock = await startMock(() => ({
      body: {
        choices: [{ message: { content: '{"score":8,"reason":"ok"}' } }],
        usage: {
          opencode: {
            tokens: { input: 210, output: 30 },
            list_cost: 0.0042,
          },
        },
      },
    }));
    const provider = createProvider({
      id: 'opencode',
      settings: {
        ...baseSettings(mock.port),
        baseUrl: `http://127.0.0.1:${mock.port}/inference/go`,
      },
      apiKey: 'k',
      maxRetries: 0,
    });
    const result = await provider.completeJson({ system: 's', userText: 'u' });
    expect(result.usage.source).toBe('actual');
    expect(result.usage.promptTokens).toBe(210);
    expect(result.usage.completionTokens).toBe(30);
    expect(result.usage.totalTokens).toBe(240);
    expect(result.usage.costUsd).toBeCloseTo(0.0042);
    expect(mock.requests[0].url).toBe('/inference/go/openai/v1/chat/completions');
  });

  it('rejects invalid JSON and missing choices', async () => {
    mock = await startMock(() => ({
      body: { choices: [{ message: { content: 'not json at all' } }] },
    }));
    const provider = createProvider({
      id: 'opencode',
      settings: baseSettings(mock.port),
      apiKey: 'k',
      maxRetries: 0,
    });
    await expect(provider.completeJson({ system: 's', userText: 'u' })).rejects.toBeInstanceOf(AiProviderError);
    await mock.close();
    mock = await startMock(() => ({ body: { choices: [] } }));
    const provider2 = createProvider({
      id: 'opencode',
      settings: baseSettings(mock.port),
      apiKey: 'k',
      maxRetries: 0,
    });
    await expect(provider2.completeJson({ system: 's', userText: 'u' })).rejects.toThrow('choices');
  });

  it('retries 5xx a bounded number of times', async () => {
    mock = await startMock(() => ({ status: 503, body: { error: 'busy' } }));
    const provider = createProvider({
      id: 'opencode',
      settings: baseSettings(mock.port),
      apiKey: 'k',
      maxRetries: 1,
    });
    await expect(provider.completeJson({ system: 's', userText: 'u' })).rejects.toThrow('503');
    expect(mock.requests).toHaveLength(2);
  });

  it('refuses to create a desktop Doubao through the HTTP factory', () => {
    expect(() =>
      createProvider({
        id: 'doubao',
        settings: baseSettings(1),
        apiKey: 'k',
        maxRetries: 0,
      }),
    ).toThrow('桌面版');
  });
});
