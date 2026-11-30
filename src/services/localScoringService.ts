import fs from 'node:fs';
import type { LocalScore, LocalScoreDetails } from '../domain/types';
import { LOCAL_ALGORITHM_VERSION } from '../domain/types';
import type { PhotoRepository } from '../repositories/photoRepo';
import type { ScoreRepository } from '../repositories/scoreRepo';
import type { SettingsStore } from './settingsStore';
import type { ImageWorkerPool } from './workerPool';

export class LocalScoringService {
  constructor(
    private readonly deps: {
      settings: SettingsStore;
      photos: PhotoRepository;
      scores: ScoreRepository;
      pool: ImageWorkerPool;
    },
  ) {}

  /**
   * Offline-only technical scoring. This service has no AI/provider dependency by design,
   * so local scoring cannot accidentally trigger a network request.
   */
  async scoreOne(
    photoId: string,
    options: { force?: boolean; signal?: AbortSignal } = {},
  ): Promise<LocalScore> {
    const row = this.deps.photos.getRow(photoId);
    if (!row) throw new Error('照片不存在');
    if (!fs.existsSync(row.path)) {
      this.deps.photos.refreshMissing(photoId);
      throw new Error('原图缺失，无法进行本地评分');
    }
    const settings = this.deps.settings.get();
    const thresholdHash = this.deps.settings.thresholdHash();
    if (!options.force) {
      const cached = this.deps.scores.getLocal(photoId);
      if (
        cached &&
        cached.contentHash === row.content_hash &&
        cached.thresholdHash === thresholdHash &&
        cached.algorithmVersion === LOCAL_ALGORITHM_VERSION
      ) {
        return {
          photoId,
          score: cached.score,
          details: cached.details,
          contentHash: cached.contentHash,
          createdAt: cached.createdAt,
          stale: false,
        };
      }
    }
    const result = await this.deps.pool.runLocalScore(
      {
        inputPath: row.path,
        thresholds: settings.localScore,
        thresholdHash,
      },
      options.signal,
    );
    this.deps.scores.upsertLocal({
      photoId,
      score: result.score,
      details: result.details,
      algorithmVersion: LOCAL_ALGORITHM_VERSION,
      thresholdHash,
      contentHash: row.content_hash,
    });
    const stored = this.deps.scores.getLocal(photoId);
    if (!stored) throw new Error('本地评分保存失败');
    return {
      photoId,
      score: stored.score,
      details: stored.details as LocalScoreDetails,
      contentHash: stored.contentHash,
      createdAt: stored.createdAt,
      stale: false,
    };
  }
}
