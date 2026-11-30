import type { CameraLook, CameraLookMode, Photo } from '../domain/types';
import { isRawPath } from '../image/rawDecode';
import type { PhotoRepository } from '../repositories/photoRepo';
import type { ImageWorkerPool } from './workerPool';

export interface ResolvedCameraLook {
  mode: CameraLookMode;
  look: CameraLook | null;
  warning?: string;
}

export class CameraLookService {
  private readonly inflight = new Map<string, Promise<CameraLook>>();

  constructor(
    private readonly deps: {
      photos: PhotoRepository;
      pool: ImageWorkerPool;
    },
  ) {}

  async resolve(photo: Photo, signal?: AbortSignal): Promise<ResolvedCameraLook> {
    const mode = photo.cameraLook || 'auto';
    if (!isRawPath(photo.path) || mode !== 'auto') {
      return { mode, look: null };
    }
    const cached = this.deps.photos.getCameraLook(photo.id, photo.contentHash);
    if (cached) return { mode, look: cached };
    const key = `${photo.id}:${photo.contentHash}`;
    let pending = this.inflight.get(key);
    if (!pending) {
      pending = this.deps.pool.runCameraMatch(photo.path, signal);
      this.inflight.set(key, pending);
      pending.finally(() => this.inflight.delete(key)).catch(() => undefined);
    }
    try {
      const look = await pending;
      this.deps.photos.saveCameraLook(photo.id, photo.contentHash, look);
      return { mode, look };
    } catch (error) {
      return {
        mode,
        look: null,
        warning: `相机匹配失败，已回退为中性解码：${error instanceof Error ? error.message : String(error)}`,
      };
    }
  }
}
