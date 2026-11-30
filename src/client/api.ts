export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly payload?: unknown,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

async function parseResponse(response: Response): Promise<unknown> {
  const type = response.headers.get('content-type') || '';
  if (type.includes('application/json')) return response.json();
  const text = await response.text();
  return text || null;
}

export async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, {
    ...init,
    headers: {
      ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
      ...(init?.headers || {}),
    },
  });
  const payload = await parseResponse(response);
  if (!response.ok) {
    const record = payload && typeof payload === 'object' ? (payload as Record<string, unknown>) : null;
    const message = record && typeof record.error === 'string' ? record.error : `请求失败 (${response.status})`;
    throw new ApiError(response.status, message, payload);
  }
  return payload as T;
}

export async function apiPost<T>(path: string, body: unknown): Promise<T> {
  return api<T>(path, { method: 'POST', body: JSON.stringify(body ?? {}) });
}

export async function apiPut<T>(path: string, body: unknown): Promise<T> {
  return api<T>(path, { method: 'PUT', body: JSON.stringify(body ?? {}) });
}

export async function apiPatch<T>(path: string, body: unknown): Promise<T> {
  return api<T>(path, { method: 'PATCH', body: JSON.stringify(body ?? {}) });
}

export async function apiDelete<T>(path: string): Promise<T> {
  return api<T>(path, { method: 'DELETE' });
}

export async function fetchPreview(body: unknown, photoId: string, signal?: AbortSignal): Promise<Blob> {
  const response = await fetch(`/api/photos/${encodeURIComponent(photoId)}/preview`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal,
  });
  if (!response.ok) {
    const payload = await parseResponse(response);
    const record = payload && typeof payload === 'object' ? (payload as Record<string, unknown>) : null;
    const message = record && typeof record.error === 'string' ? record.error : `预览生成失败 (${response.status})`;
    throw new ApiError(response.status, message, payload);
  }
  return response.blob();
}
