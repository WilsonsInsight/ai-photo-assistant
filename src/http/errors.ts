import type { NextFunction, Request, Response } from 'express';
import { ZodError } from 'zod';
import { AiProviderError } from '../ai/provider';

export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
    this.name = 'HttpError';
  }
}

export function errorHandler(
  error: unknown,
  req: Request,
  res: Response,
  _next: NextFunction,
): void {
  if (res.headersSent) return;
  if (error instanceof ZodError) {
    res.status(400).json({
      error: '参数校验失败',
      issues: error.issues.map((issue) => ({
        path: issue.path.join('.'),
        message: issue.message,
      })),
    });
    return;
  }
  if (error instanceof HttpError) {
    res.status(error.status).json({ error: error.message, details: error.details });
    return;
  }
  if (error instanceof AiProviderError) {
    const status =
      error.kind === 'config' ? 400 : error.kind === 'timeout' ? 504 : error.kind === 'cancelled' ? 499 : 502;
    console.error(`[ai] ${req.method} ${req.path} -> ${error.message}`);
    res.status(status).json({ error: error.message });
    return;
  }
  const message = error instanceof Error ? error.message : String(error);
  // Never log request bodies; they may contain image data or credentials.
  console.error(`[api] ${req.method} ${req.path} -> ${message}`);
  res.status(500).json({ error: message });
}
