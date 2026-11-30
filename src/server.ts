import path from 'node:path';
import express from 'express';
import type { Server } from 'node:http';
import type { Express, NextFunction, Request, Response } from 'express';
import { APP_ROOT, HOST, PORT } from './config';
import { createContext, type AppContext } from './context';
import { errorHandler } from './http/errors';
import { aiRoutes } from './http/routes/ai';
import { albumRoutes } from './http/routes/albums';
import { exportRoutes } from './http/routes/exports';
import { gradingRoutes } from './http/routes/grading';
import { jobRoutes } from './http/routes/jobs';
import { photoRoutes } from './http/routes/photos';
import { settingsRoutes } from './http/routes/settings';

const LOCAL_HOSTS: Record<string, boolean> = {
  '127.0.0.1': true,
  localhost: true,
  '::1': true,
  '[::1]': true,
};

function originGuard(req: Request, res: Response, next: NextFunction): void {
  if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
    next();
    return;
  }
  const origin = req.headers.origin;
  if (origin) {
    try {
      const host = new URL(origin).hostname;
      if (!LOCAL_HOSTS[host]) {
        res.status(403).json({ error: '仅允许本机页面调用本地 API' });
        return;
      }
    } catch {
      res.status(403).json({ error: 'Origin 无效' });
      return;
    }
  }
  next();
}

export function createApp(ctx: AppContext): Express {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '2mb' }));
  app.use(originGuard);
  app.use('/api', (_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true });
  });
  app.use('/api', photoRoutes(ctx));
  app.use('/api', albumRoutes(ctx));
  app.use('/api', jobRoutes(ctx));
  app.use('/api', aiRoutes(ctx));
  app.use('/api', gradingRoutes(ctx));
  app.use('/api', exportRoutes(ctx));
  app.use('/api', settingsRoutes(ctx));

  app.use(express.static(path.join(APP_ROOT, 'public'), { maxAge: 0, etag: true }));
  app.get(/.*/, (req, res, next) => {
    if (req.path.startsWith('/api/')) {
      next();
      return;
    }
    res.sendFile(path.join(APP_ROOT, 'public', 'index.html'));
  });
  app.use('/api', (_req, res) => {
    res.status(404).json({ error: '接口不存在' });
  });
  app.use(errorHandler);
  return app;
}

export interface StartedServer {
  ctx: AppContext;
  server: Server;
}

export async function startServer(options: {
  host?: string;
  port?: number;
  dataDir?: string;
} = {}): Promise<StartedServer> {
  const ctx = createContext({ dataDir: options.dataDir });
  const app = createApp(ctx);
  const host = options.host ?? HOST;
  const port = options.port ?? PORT;
  const { promise, resolve, reject } = Promise.withResolvers<StartedServer>();
  const server = app.listen(port, host, () => resolve({ ctx, server }));
  server.once('error', reject);
  return promise;
}

async function main(): Promise<void> {
  const { ctx, server } = await startServer();
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : PORT;
  console.log(`AI 照片后期助手已启动: http://${HOST}:${port}`);
  console.log(`数据目录: ${ctx.dataDir}`);
  const shutdown = () => {
    console.log('正在关闭...');
    server.close(() => {
      void ctx.close().finally(() => process.exit(0));
    });
    setTimeout(() => process.exit(1), 5000).unref();
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

if (require.main === module) {
  void main();
}
