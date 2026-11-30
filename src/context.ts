import path from 'node:path';
import type Database from 'better-sqlite3';
import type { AiProvider } from './ai/provider';
import { openDatabase } from './db/database';
import { AlbumRepository } from './repositories/albumRepo';
import { ExportRepository } from './repositories/exportRepo';
import { GradingRepository } from './repositories/gradingRepo';
import { JobRepository } from './repositories/jobRepo';
import { PhotoRepository } from './repositories/photoRepo';
import { ScoreRepository } from './repositories/scoreRepo';
import { TagRepository } from './repositories/tagRepo';
import { AiService } from './services/aiService';
import { CameraLookService } from './services/cameraLookService';
import { ExportService } from './services/exportService';
import { ImportService } from './services/importService';
import { JobService } from './services/jobService';
import { LocalScoringService } from './services/localScoringService';
import { PreviewService } from './services/previewService';
import { SecretStore } from './services/secrets';
import { SettingsStore } from './services/settingsStore';
import { ImageWorkerPool } from './services/workerPool';
import { APP_ROOT, DATA_DIR, WORKER_COUNT } from './config';

export interface ContextOptions {
  dataDir?: string;
  imageWorkers?: number;
  aiProviderOverride?: AiProvider;
  preferDpapi?: boolean;
}

export interface AppContext {
  db: Database.Database;
  dataDir: string;
  thumbsDir: string;
  previewsDir: string;
  settings: SettingsStore;
  secrets: SecretStore;
  photos: PhotoRepository;
  scores: ScoreRepository;
  tags: TagRepository;
  grading: GradingRepository;
  albums: AlbumRepository;
  exports: ExportRepository;
  jobRepo: JobRepository;
  jobs: JobService;
  pool: ImageWorkerPool;
  ai: AiService;
  cameraLook: CameraLookService;
  localScoring: LocalScoringService;
  previews: PreviewService;
  imports: ImportService;
  exportService: ExportService;
  close: () => Promise<void>;
}

export function createContext(options: ContextOptions = {}): AppContext {
  const dataDir = path.resolve(options.dataDir || DATA_DIR);
  const dbPath = path.join(dataDir, 'library.db');
  const thumbsDir = path.join(dataDir, 'thumbs');
  const previewsDir = path.join(dataDir, 'previews');
  const db = openDatabase(dbPath, dataDir);
  const settings = new SettingsStore(db);
  const secrets = new SecretStore(db, {
    keyFile: path.join(dataDir, '.secret.key'),
    preferDpapi: options.preferDpapi,
  });
  const photos = new PhotoRepository(db, () => settings.thresholdHash());
  const scores = new ScoreRepository(db);
  const tags = new TagRepository(db);
  const grading = new GradingRepository(db);
  const albums = new AlbumRepository(db);
  const exports = new ExportRepository(db);
  const jobRepo = new JobRepository(db);
  const jobs = new JobService(db, jobRepo);
  const pool = new ImageWorkerPool(options.imageWorkers ?? WORKER_COUNT);
  const ai = new AiService(db, {
    settings,
    secrets,
    photos,
    scores,
    tags,
    grading,
    exports,
    providerOverride: options.aiProviderOverride,
  });
  const localScoring = new LocalScoringService({ settings, photos, scores, pool });
  const cameraLook = new CameraLookService({ photos, pool });
  const previews = new PreviewService({ photos, grading, pool, cameraLook, previewsDir });
  const imports = new ImportService(photos, thumbsDir);
  const exportService = new ExportService({
    exports,
    photos,
    grading,
    jobs,
    pool,
    settings,
    cameraLook,
    captionTrigger: async (exportId) => {
      await ai.captionForExport(exportId);
    },
  });
  return {
    db,
    dataDir,
    thumbsDir,
    previewsDir,
    settings,
    secrets,
    photos,
    scores,
    tags,
    grading,
    albums,
    exports,
    jobRepo,
    jobs,
    pool,
    ai,
    cameraLook,
    localScoring,
    previews,
    imports,
    exportService,
    close: async () => {
      await pool.close();
      db.close();
    },
  };
}

export { APP_ROOT };
