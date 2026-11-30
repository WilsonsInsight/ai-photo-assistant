import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { once } from 'node:events';
import { createContext, type AppContext } from '../../src/context';
import { createApp } from '../../src/server';
import type { AiCompletionRequest, AiCompletionResult, AiProvider } from '../../src/ai/provider';
import type { ProviderId, ProviderSettings, TokenUsage } from '../../src/domain/types';

export function usage(input = 120, output = 30): TokenUsage {
  return {
    promptTokens: input,
    completionTokens: output,
    totalTokens: input + output,
    costUsd: 0.00012,
    source: 'actual',
    raw: { prompt_tokens: input, completion_tokens: output, total_tokens: input + output },
  };
}

export class FakeProvider implements AiProvider {
  readonly id: ProviderId = 'doubao';
  readonly model = 'mock-vision-model';
  readonly settings: ProviderSettings = {
    baseUrl: 'http://mock.local/api/v3',
    model: 'mock-vision-model',
    timeoutMs: 5000,
    concurrency: 2,
  };
  readonly calls: AiCompletionRequest[] = [];

  constructor(
    private readonly handler: (request: AiCompletionRequest, index: number) => AiCompletionResult | Promise<AiCompletionResult>,
  ) {}

  async completeJson(request: AiCompletionRequest): Promise<AiCompletionResult> {
    this.calls.push(request);
    return this.handler(request, this.calls.length - 1);
  }

  count(marker: string): number {
    return this.calls.filter((call) => call.userText.includes(marker)).length;
  }
}

export function fakeResult(json: unknown, tokenUsage = usage()): AiCompletionResult {
  return { json, usage: tokenUsage, rawText: JSON.stringify(json) };
}

export interface TestApp {
  ctx: AppContext;
  base: string;
  dataDir: string;
  server: Server;
  provider: FakeProvider;
  close: () => Promise<void>;
}

export async function startTestApp(options: {
  provider?: FakeProvider;
  dataDir?: string;
} = {}): Promise<TestApp> {
  const dataDir = options.dataDir || fs.mkdtempSync(path.join(os.tmpdir(), 'aipa-data-'));
  const provider = options.provider || new FakeProvider(() => fakeResult({ score: 8, reason: 'mock' }));
  const ctx = createContext({
    dataDir,
    imageWorkers: 1,
    aiProviderOverride: provider,
    preferDpapi: false,
  });
  const app = createApp(ctx);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const port = (server.address() as AddressInfo).port;
  return {
    ctx,
    base: `http://127.0.0.1:${port}`,
    dataDir,
    server,
    provider,
    close: async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await ctx.close();
      if (!options.dataDir) fs.rmSync(dataDir, { recursive: true, force: true });
    },
  };
}

export async function jsonFetch<T>(
  base: string,
  route: string,
  init?: RequestInit,
): Promise<{ status: number; body: T }> {
  const response = await fetch(`${base}${route}`, {
    ...init,
    headers: {
      ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
      ...(init?.headers || {}),
    },
  });
  const text = await response.text();
  let body: unknown = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = text;
  }
  return { status: response.status, body: body as T };
}

export function post<T>(base: string, route: string, body: unknown): Promise<{ status: number; body: T }> {
  return jsonFetch<T>(base, route, { method: 'POST', body: JSON.stringify(body) });
}

export function patch<T>(base: string, route: string, body: unknown): Promise<{ status: number; body: T }> {
  return jsonFetch<T>(base, route, { method: 'PATCH', body: JSON.stringify(body) });
}

export function put<T>(base: string, route: string, body: unknown): Promise<{ status: number; body: T }> {
  return jsonFetch<T>(base, route, { method: 'PUT', body: JSON.stringify(body) });
}

export function del<T>(base: string, route: string): Promise<{ status: number; body: T }> {
  return jsonFetch<T>(base, route, { method: 'DELETE' });
}
