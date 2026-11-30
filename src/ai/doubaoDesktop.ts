import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import type { AiCompletionRequest, AiCompletionResult, AiProvider } from './provider';
import { AiProviderError } from './provider';
import { parseAiJson } from './schemas';
import { DOUBAO_DESKTOP_MODEL, type ProviderSettings, type TokenUsage } from '../domain/types';

const execFileAsync = promisify(execFile);
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

const CHAT_INPUT = '.tiptap.ProseMirror';
const RECEIVE_MESSAGE = '[data-testid="receive_message"]';
const CREATE_BUTTON = '[data-testid="create_conversation_button"]';
const FILE_INPUT =
  '[data-testid="upload-file-input"] input[type=file], input[type=file][accept*="jpg"], input[type=file]';

interface CdpMessage {
  id?: number;
  method?: string;
  result?: Record<string, unknown>;
  error?: { message?: string };
}

async function httpJson(url: string, timeoutMs = 3000): Promise<Record<string, unknown> | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, { signal: controller.signal });
    if (!response.ok) return null;
    return (await response.json()) as Record<string, unknown>;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export async function isDoubaoDebugPortUp(port = 9333): Promise<boolean> {
  const version = await httpJson(`http://127.0.0.1:${port}/json/version`, 1500);
  return Boolean(version && version.webSocketDebuggerUrl);
}

class DoubaoCdp {
  private ws: WebSocket | null = null;
  private seq = 0;
  private pending = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void; timer: NodeJS.Timeout }>();

  constructor(
    private readonly port: number,
    private readonly timeoutMs: number,
  ) {}

  async connect(signal?: AbortSignal): Promise<void> {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) return;
    const deadline = Date.now() + Math.min(20_000, this.timeoutMs);
    let targetUrl: string | null = null;
    while (Date.now() < deadline) {
      if (signal?.aborted) throw new AiProviderError('任务已取消', 'cancelled');
      const list = (await httpJson(`http://127.0.0.1:${this.port}/json/list`, 2000)) as unknown;
      if (Array.isArray(list)) {
        const chat = list.find(
          (item) =>
            item &&
            typeof item === 'object' &&
            typeof (item as Record<string, unknown>).url === 'string' &&
            ((item as Record<string, unknown>).url as string).includes('doubao-chat/chat'),
        ) as Record<string, unknown> | undefined;
        if (chat && typeof chat.webSocketDebuggerUrl === 'string') {
          targetUrl = chat.webSocketDebuggerUrl;
          break;
        }
      }
      await sleep(700);
    }
    if (!targetUrl) {
      throw new AiProviderError('没找到豆包聊天页（豆包可能还停在启动/登录页）', 'desktop');
    }
    const { promise, resolve, reject } = Promise.withResolvers<void>();
    const ws = new WebSocket(targetUrl);
    ws.addEventListener('open', () => {
      this.ws = ws;
      resolve();
    });
    ws.addEventListener('error', () => reject(new AiProviderError('CDP 连接失败', 'desktop')));
    ws.addEventListener('close', () => {
      this.ws = null;
      for (const pending of this.pending.values()) {
        clearTimeout(pending.timer);
        pending.reject(new AiProviderError('CDP 连接已断开', 'desktop'));
      }
      this.pending.clear();
    });
    ws.addEventListener('message', (event) => {
      let message: CdpMessage;
      try {
        message = JSON.parse(String(event.data)) as CdpMessage;
      } catch {
        return;
      }
      if (!message.id || !this.pending.has(message.id)) return;
      const pending = this.pending.get(message.id)!;
      this.pending.delete(message.id);
      clearTimeout(pending.timer);
      if (message.error) pending.reject(new AiProviderError(message.error.message || 'CDP 调用失败', 'desktop'));
      else pending.resolve(message.result);
    });
    await promise;
    await this.call('Runtime.enable');
    await this.call('DOM.enable');
    await this.call('Page.enable');
  }

  call(method: string, params: Record<string, unknown> = {}, timeoutMs = 30_000): Promise<Record<string, unknown>> {
    if (!this.ws) return Promise.reject(new AiProviderError('CDP 未连接', 'desktop'));
    const { promise, resolve, reject } = Promise.withResolvers<Record<string, unknown>>();
    const id = ++this.seq;
    const timer = setTimeout(() => {
      this.pending.delete(id);
      reject(new AiProviderError(`CDP 超时: ${method}`, 'desktop'));
    }, timeoutMs);
    this.pending.set(id, { resolve: resolve as (value: unknown) => void, reject, timer });
    this.ws.send(JSON.stringify({ id, method, params }));
    return promise;
  }

  async eval(expression: string, signal?: AbortSignal): Promise<unknown> {
    if (signal?.aborted) throw new AiProviderError('任务已取消', 'cancelled');
    const result = (await this.call('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: false,
      userGesture: true,
    })) as { result?: { value?: unknown }; exceptionDetails?: { exception?: { description?: string }; text?: string } };
    if (result.exceptionDetails) {
      const detail = result.exceptionDetails.exception?.description || result.exceptionDetails.text || '页面脚本出错';
      throw new AiProviderError(detail, 'desktop');
    }
    return result.result?.value;
  }

  async click(selector: string, signal?: AbortSignal): Promise<void> {
    const box = (await this.eval(
      `(() => {
        const el = document.querySelector(${JSON.stringify(selector)});
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
      })()`,
      signal,
    )) as { x: number; y: number } | null;
    if (!box) throw new AiProviderError(`找不到页面元素: ${selector}`, 'desktop');
    for (const type of ['mousePressed', 'mouseReleased']) {
      await this.call('Input.dispatchMouseEvent', {
        type,
        x: box.x,
        y: box.y,
        button: 'left',
        clickCount: 1,
      });
      await sleep(60);
    }
  }

  async waitFor(expression: string, timeoutMs = 20_000, signal?: AbortSignal): Promise<boolean> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (signal?.aborted) throw new AiProviderError('任务已取消', 'cancelled');
      try {
        if (await this.eval(`(() => !!( ${expression} ))()`, signal)) return true;
      } catch {
        // Page still navigating.
      }
      await sleep(500);
    }
    return false;
  }

  async newChat(signal?: AbortSignal): Promise<void> {
    const hasButton = Boolean(await this.eval(`!!document.querySelector(${JSON.stringify(CREATE_BUTTON)})`, signal));
    if (hasButton) await this.click(CREATE_BUTTON, signal);
    else await this.eval('location.href = "chrome://doubao-chat/chat"', signal);
    const ready = await this.waitFor(
      `(() => {
        const ed = document.querySelector(${JSON.stringify(CHAT_INPUT)});
        const msgs = document.querySelectorAll(${JSON.stringify(RECEIVE_MESSAGE)}).length;
        return !!ed && ed.innerText.trim().length === 0 && msgs === 0;
      })()`,
      15_000,
      signal,
    );
    if (!ready) throw new AiProviderError('豆包新对话没有准备好', 'desktop');
  }

  async attachImage(filePath: string, signal?: AbortSignal): Promise<void> {
    await this.waitFor(`document.querySelector(${JSON.stringify(CHAT_INPUT)})`, 25_000, signal);
    let nodeId = 0;
    for (let attempt = 0; attempt < 40 && !nodeId; attempt += 1) {
      const { root } = (await this.call('DOM.getDocument', { depth: -1, pierce: true })) as {
        root: { nodeId: number };
      };
      const found = (await this.call('DOM.querySelector', { nodeId: root.nodeId, selector: FILE_INPUT })) as {
        nodeId: number;
      };
      nodeId = found.nodeId;
      if (!nodeId) {
        const result = (await this.call('Runtime.evaluate', {
          expression: `document.querySelector(${JSON.stringify(FILE_INPUT)})`,
          returnByValue: false,
        })) as { result?: { objectId?: string } };
        if (result.result?.objectId) {
          const requested = (await this.call('DOM.requestNode', { objectId: result.result.objectId })) as {
            nodeId: number;
          };
          nodeId = requested.nodeId;
        }
      }
      if (!nodeId) await sleep(500);
    }
    if (!nodeId) throw new AiProviderError('豆包页面上没有上传文件的 input', 'desktop');
    await this.call('DOM.setFileInputFiles', { files: [filePath], nodeId });
    const baseName = path.basename(filePath);
    const deadline = Date.now() + 25_000;
    while (Date.now() < deadline) {
      if (signal?.aborted) throw new AiProviderError('任务已取消', 'cancelled');
      const cards = (await this.eval(
        `(() => [...document.querySelectorAll('[data-testid="attachment-image-card"], [data-testid="attachment-file-card"], [data-testid="carousel-item"]')].map(c => c.getAttribute('aria-label') || c.innerText || ''))()`,
        signal,
      )) as string[];
      if (Array.isArray(cards) && cards.some((text) => text && text.includes(baseName))) return;
      await sleep(400);
    }
    throw new AiProviderError('照片没能上传进豆包', 'desktop');
  }

  async typeText(text: string, signal?: AbortSignal): Promise<void> {
    const ok = await this.eval(
      `(() => {
        const ed = document.querySelector(${JSON.stringify(CHAT_INPUT)});
        if (!ed) return false;
        ed.focus();
        const dt = new DataTransfer();
        dt.setData('text/plain', ${JSON.stringify(text)});
        ed.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
        return ed.innerText.trim().length > 0;
      })()`,
      signal,
    );
    if (!ok) throw new AiProviderError('提示词没有写进豆包输入框', 'desktop');
  }

  async submit(signal?: AbortSignal): Promise<void> {
    const before = Number(
      (await this.eval(`document.querySelectorAll(${JSON.stringify(RECEIVE_MESSAGE)}).length`, signal)) || 0,
    );
    for (const type of ['keyDown', 'keyUp']) {
      await this.call('Input.dispatchKeyEvent', {
        type,
        windowsVirtualKeyCode: 13,
        nativeVirtualKeyCode: 13,
        key: 'Enter',
        code: 'Enter',
        text: type === 'keyDown' ? '\r' : undefined,
      });
    }
    const deadline = Date.now() + 20_000;
    while (Date.now() < deadline) {
      if (signal?.aborted) throw new AiProviderError('任务已取消', 'cancelled');
      const state = (await this.eval(
        `(() => {
          const ed = document.querySelector(${JSON.stringify(CHAT_INPUT)});
          return {
            count: document.querySelectorAll(${JSON.stringify(RECEIVE_MESSAGE)}).length,
            empty: !ed || ed.innerText.trim().length === 0,
          };
        })()`,
        signal,
      )) as { count: number; empty: boolean };
      if (state.count > before || state.empty) return;
      await sleep(400);
    }
    throw new AiProviderError('豆包没有接受发送操作', 'desktop');
  }

  async waitReply(timeoutMs: number, signal?: AbortSignal): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    let lastLength = -1;
    let stable = 0;
    let sawText = false;
    while (Date.now() < deadline) {
      if (signal?.aborted) throw new AiProviderError('任务已取消', 'cancelled');
      const state = (await this.eval(
        `(() => {
          const nodes = document.querySelectorAll(${JSON.stringify(RECEIVE_MESSAGE)});
          if (!nodes.length) return { n: 0, len: 0, copy: false };
          const last = nodes[nodes.length - 1];
          const body = last.querySelector('[data-testid="message_text_content"]') || last;
          return {
            n: nodes.length,
            len: (body.innerText || '').length,
            copy: !!last.querySelector('[data-testid="message_action_copy"]'),
          };
        })()`,
        signal,
      )) as { n: number; len: number; copy: boolean };
      if (state.n > 0 && state.len > 0) sawText = true;
      if (sawText && state.len === lastLength) stable += 1;
      else stable = 0;
      lastLength = state.len;
      if (sawText && state.copy && stable >= 3) return;
      await sleep(900);
    }
    if (sawText) return;
    throw new AiProviderError(`豆包在 ${Math.round(timeoutMs / 1000)} 秒内没有回复`, 'timeout');
  }

  async readReply(signal?: AbortSignal): Promise<string> {
    const text = await this.eval(
      `(() => {
        const nodes = document.querySelectorAll(${JSON.stringify(RECEIVE_MESSAGE)});
        if (!nodes.length) return '';
        const last = nodes[nodes.length - 1];
        const body = last.querySelector('[data-testid="message_text_content"]') || last;
        return (body.innerText || '').trim();
      })()`,
      signal,
    );
    return typeof text === 'string' ? text : '';
  }

  close(): void {
    if (!this.ws) return;
    try {
      this.ws.close();
    } catch {
      // ignore
    }
    this.ws = null;
  }
}

export const UNKNOWN_DESKTOP_USAGE: TokenUsage = {
  promptTokens: null,
  completionTokens: null,
  totalTokens: null,
  costUsd: null,
  source: 'unknown',
  raw: { source: 'doubao-desktop' },
};

let desktopQueue: Promise<unknown> = Promise.resolve();

/** Doubao desktop is a single GUI channel; all requests must run one at a time. */
function serialize<T>(fn: () => Promise<T>): Promise<T> {
  const next = desktopQueue.then(fn, fn);
  desktopQueue = next.then(
    () => undefined,
    () => undefined,
  );
  return next;
}

export class DoubaoDesktopProvider implements AiProvider {
  readonly id = 'doubao' as const;
  readonly model = DOUBAO_DESKTOP_MODEL;

  constructor(readonly settings: ProviderSettings) {}

  async completeJson(request: AiCompletionRequest): Promise<AiCompletionResult> {
    return serialize(() => this.run(request));
  }

  private async run(request: AiCompletionRequest): Promise<AiCompletionResult> {
    const port = this.settings.cdpPort || 9333;
    const timeoutMs = this.settings.timeoutMs || 180_000;
    const signal = request.signal;
    let tempDir: string | null = null;
    let cdp: DoubaoCdp | null = null;
    try {
      if (signal?.aborted) throw new AiProviderError('任务已取消', 'cancelled');
      let imagePath: string | null = null;
      if (request.image) {
        tempDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'aipa-doubao-'));
        const ext = request.imageMime === 'image/png' ? '.png' : request.imageMime === 'image/webp' ? '.webp' : '.jpg';
        imagePath = path.join(tempDir, `photo${ext}`);
        await fs.promises.writeFile(imagePath, request.image);
      }
      cdp = new DoubaoCdp(port, timeoutMs);
      await this.ensureRunning(port, signal);
      await cdp.connect(signal);
      const prompt = `${request.system}\n\n${request.userText}`;
      let sent = false;
      const steps = async () => {
        await cdp!.newChat(signal);
        if (imagePath) {
          await cdp!.attachImage(imagePath, signal);
          await sleep(900);
        }
        await cdp!.typeText(prompt, signal);
        await sleep(300);
        sent = true;
        await cdp!.submit(signal);
        await cdp!.waitReply(timeoutMs, signal);
        return cdp!.readReply(signal);
      };
      let text = '';
      for (let attempt = 0; attempt < 3; attempt += 1) {
        try {
          text = await steps();
          break;
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          const canRetry = !sent || /navigated|closed|CDP 连接已断开|Target|Session|file input/i.test(message);
          if (!canRetry || attempt === 2) throw error;
          cdp.close();
          await cdp.connect(signal);
          await sleep(1200);
        }
      }
      if (!text.trim()) throw new AiProviderError('豆包返回了空回复', 'response');
      let json: unknown;
      try {
        json = parseAiJson(text);
      } catch (error) {
        throw new AiProviderError(
          `豆包回复中没有合法 JSON：${(error as Error).message}`,
          'response',
        );
      }
      return { json, usage: UNKNOWN_DESKTOP_USAGE, rawText: text };
    } catch (error) {
      if (error instanceof AiProviderError) throw error;
      throw new AiProviderError(
        `豆包桌面版调用失败：${error instanceof Error ? error.message : String(error)}`,
        'desktop',
      );
    } finally {
      cdp?.close();
      if (tempDir) await fs.promises.rm(tempDir, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  private async ensureRunning(port: number, signal?: AbortSignal): Promise<void> {
    if (await isDoubaoDebugPortUp(port)) return;
    const exePath = this.settings.exePath?.trim();
    if (!exePath) {
      throw new AiProviderError('未配置豆包桌面版可执行文件路径', 'config');
    }
    if (!fs.existsSync(exePath)) {
      throw new AiProviderError(`豆包桌面版路径不存在: ${exePath}`, 'config');
    }
    if (this.settings.autoRestart === false) {
      throw new AiProviderError(
        `豆包未在调试端口 ${port} 运行，且自动重启已关闭。请手动以 --remote-debugging-port=${port} 启动豆包，或在设置中开启自动重启。`,
        'config',
      );
    }
    const exeName = path.basename(exePath);
    await execFileAsync('taskkill.exe', ['/IM', exeName, '/F'], { windowsHide: true }).catch(() => undefined);
    await sleep(1800);
    const child = spawn(exePath, [`--remote-debugging-port=${port}`], {
      detached: true,
      stdio: 'ignore',
      windowsHide: false,
    });
    child.unref();
    const deadline = Date.now() + Math.min(60_000, this.settings.timeoutMs || 60_000);
    while (Date.now() < deadline) {
      if (signal?.aborted) throw new AiProviderError('任务已取消', 'cancelled');
      if (await isDoubaoDebugPortUp(port)) return;
      await sleep(800);
    }
    throw new AiProviderError(
      `豆包没有在调试端口 ${port} 上启动。请确认已登录，或在设置中关闭自动重启后手动以 --remote-debugging-port=${port} 启动。`,
      'desktop',
    );
  }
}

export function createDoubaoDesktopProvider(settings: ProviderSettings): AiProvider {
  return new DoubaoDesktopProvider(settings);
}
