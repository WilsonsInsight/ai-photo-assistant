import http from 'node:http';
import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import { once } from 'node:events';
import { describe, expect, it } from 'vitest';
import { WebSocketServer } from 'ws';
import { DoubaoDesktopProvider } from '../src/ai/doubaoDesktop';
import { AiProviderError } from '../src/ai/provider';

interface MockCdp {
  port: number;
  commands: Array<{ method: string; params: Record<string, unknown>; expression?: string }>;
  files: string[];
  reply: string;
  close: () => Promise<void>;
}

async function startMockCdp(reply = '{"score":8,"reason":"desktop mock","dimensions":{"composition":8,"theme":8,"color":8,"technical":8}}'): Promise<MockCdp> {
  const commands: MockCdp['commands'] = [];
  const files: string[] = [];
  let typed = false;
  let submitted = false;
  const server = http.createServer((req, res) => {
    if (req.url === '/json/version') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ webSocketDebuggerUrl: `ws://127.0.0.1:${(server.address() as AddressInfo).port}/devtools/page/1` }));
      return;
    }
    if (req.url === '/json/list') {
      const port = (server.address() as AddressInfo).port;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify([
          {
            id: 'page-1',
            url: 'chrome://doubao-chat/chat',
            webSocketDebuggerUrl: `ws://127.0.0.1:${port}/devtools/page/1`,
          },
        ]),
      );
      return;
    }
    res.writeHead(404);
    res.end();
  });
  const wss = new WebSocketServer({ server });
  wss.on('connection', (socket) => {
    socket.on('message', (raw) => {
      const message = JSON.parse(String(raw)) as {
        id: number;
        method: string;
        params?: Record<string, unknown>;
      };
      const method = message.method;
      const params = message.params || {};
      const expression = typeof params.expression === 'string' ? params.expression : undefined;
      commands.push({ method, params, expression });
      if (message.method === 'Runtime.enable' || message.method === 'DOM.enable' || message.method === 'Page.enable') {
        socket.send(JSON.stringify({ id: message.id, result: {} }));
        return;
      }
      if (message.method === 'DOM.getDocument') {
        socket.send(JSON.stringify({ id: message.id, result: { root: { nodeId: 1 } } }));
        return;
      }
      if (message.method === 'DOM.querySelector') {
        socket.send(JSON.stringify({ id: message.id, result: { nodeId: 2 } }));
        return;
      }
      if (message.method === 'DOM.requestNode') {
        socket.send(JSON.stringify({ id: message.id, result: { nodeId: 2 } }));
        return;
      }
      if (message.method === 'DOM.setFileInputFiles') {
        const list = params.files;
        if (Array.isArray(list)) files.push(...list.map(String));
        socket.send(JSON.stringify({ id: message.id, result: {} }));
        return;
      }
      if (message.method === 'Input.dispatchKeyEvent') {
        submitted = true;
        socket.send(JSON.stringify({ id: message.id, result: {} }));
        return;
      }
      if (message.method === 'Input.dispatchMouseEvent') {
        socket.send(JSON.stringify({ id: message.id, result: {} }));
        return;
      }
      if (message.method === 'Runtime.evaluate' && expression) {
        let value: unknown = null;
        if (expression.includes('getBoundingClientRect')) {
          value = { x: 100, y: 100 };
        } else if (expression.includes('!!document.querySelector') && expression.includes('create_conversation_button')) {
          value = true;
        } else if (expression.includes('ed.innerText.trim().length === 0') && expression.includes('msgs === 0')) {
          value = true;
        } else if (expression.includes('count:') && expression.includes('empty:')) {
          value = { count: submitted ? 1 : 0, empty: submitted || typed };
        } else if (expression.includes('copy:')) {
          value = { n: 1, len: reply.length, copy: true };
        } else if (expression.includes('return (body.innerText')) {
          value = reply;
        } else if (expression.includes('attachment-image-card')) {
          value = files.map((file) => file.split(/[\\/]/).pop() || '');
        } else if (expression.includes('documents') || expression.includes('tiptap.ProseMirror')) {
          if (expression.includes('ClipboardEvent')) {
            typed = true;
            value = true;
          } else {
            value = true;
          }
        } else if (expression.includes('document.querySelectorAll') && expression.includes('receive_message') && expression.includes('.length')) {
          value = submitted ? 1 : 0;
        } else {
          value = null;
        }
        socket.send(JSON.stringify({ id: message.id, result: { result: { value } } }));
        return;
      }
      socket.send(JSON.stringify({ id: message.id, result: {} }));
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return {
    port: (server.address() as AddressInfo).port,
    commands,
    files,
    reply,
    close: async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

describe('Doubao desktop provider', () => {
  it('drives a CDP chat: new chat, upload, paste prompt, send, read JSON', async () => {
    const mock = await startMockCdp();
    try {
      const provider = new DoubaoDesktopProvider({
        baseUrl: '',
        model: '豆包桌面版',
        timeoutMs: 10000,
        concurrency: 1,
        exePath: 'C:\\fake\\Doubao.exe',
        cdpPort: mock.port,
        autoRestart: false,
      });
      const result = await provider.completeJson({
        system: 'SYSTEM_MARKER',
        userText: 'USER_MARKER',
        image: Buffer.from('fake-jpeg'),
        imageMime: 'image/jpeg',
      });
      expect(result.json).toEqual({
        score: 8,
        reason: 'desktop mock',
        dimensions: { composition: 8, theme: 8, color: 8, technical: 8 },
      });
      expect(result.usage.source).toBe('unknown');
      expect(mock.files).toHaveLength(1);
      expect(mock.files[0].endsWith('.jpg')).toBe(true);
      expect(fs.existsSync(mock.files[0])).toBe(false);
      const evaluated = mock.commands.filter((command) => command.method === 'Runtime.evaluate').map((command) => command.expression || '');
      expect(evaluated.some((expression) => expression.includes('attachment-image-card'))).toBe(true);
      expect(evaluated.some((expression) => expression.includes('SYSTEM_MARKER') && expression.includes('USER_MARKER'))).toBe(true);
      expect(mock.commands.some((command) => command.method === 'DOM.setFileInputFiles')).toBe(true);
      expect(mock.commands.some((command) => command.method === 'Input.dispatchKeyEvent')).toBe(true);
    } finally {
      await mock.close();
    }
  }, 20_000);

  it('reports a response without JSON as a provider error', async () => {
    const mock = await startMockCdp('这不是 JSON');
    try {
      const provider = new DoubaoDesktopProvider({
        baseUrl: '',
        model: '豆包桌面版',
        timeoutMs: 10000,
        concurrency: 1,
        exePath: 'C:\\fake\\Doubao.exe',
        cdpPort: mock.port,
        autoRestart: false,
      });
      await expect(
        provider.completeJson({ system: 's', userText: 'u', image: Buffer.from('x') }),
      ).rejects.toBeInstanceOf(AiProviderError);
    } finally {
      await mock.close();
    }
  }, 20_000);
});
