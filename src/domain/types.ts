export const GRADING_SCHEMA_VERSION = 1;
export const LOCAL_ALGORITHM_VERSION = 'local-score-v1';
export const AI_PROMPT_VERSION = '2026-11-23.2';

export type ProviderId = 'opencode' | 'doubao';

export interface GradingParams {
  /** 曝光，单位 EV，范围 -2..2 */
  exposure: number;
  /** 对比度，-100..100 */
  contrast: number;
  /** 高光，-100..100 */
  highlights: number;
  /** 阴影，-100..100 */
  shadows: number;
  /** 白色，-100..100 */
  whites: number;
  /** 黑色，-100..100 */
  blacks: number;
  /** 色温偏移，-100（冷）..100（暖）；XMP 映射为 2000K..12000K */
  temperature: number;
  /** 色调，-100（绿）..100（洋红） */
  tint: number;
  /** 自然饱和度，-100..100 */
  vibrance: number;
  /** 饱和度，-100..100 */
  saturation: number;
  /** 清晰度（局部对比度），-100..100 */
  clarity: number;
  /** 去雾（近似全局去雾），-100..100 */
  dehaze: number;
  /** 锐化，0..100 */
  sharpness: number;
  /** 降噪，0..100 */
  noiseReduction: number;
}

export const GRADING_PARAM_RANGES: Record<keyof GradingParams, [number, number]> = {
  exposure: [-2, 2],
  contrast: [-100, 100],
  highlights: [-100, 100],
  shadows: [-100, 100],
  whites: [-100, 100],
  blacks: [-100, 100],
  temperature: [-100, 100],
  tint: [-100, 100],
  vibrance: [-100, 100],
  saturation: [-100, 100],
  clarity: [-100, 100],
  dehaze: [-100, 100],
  sharpness: [0, 100],
  noiseReduction: [0, 100],
};

export const NEUTRAL_GRADING_PARAMS: GradingParams = {
  exposure: 0,
  contrast: 0,
  highlights: 0,
  shadows: 0,
  whites: 0,
  blacks: 0,
  temperature: 0,
  tint: 0,
  vibrance: 0,
  saturation: 0,
  clarity: 0,
  dehaze: 0,
  sharpness: 0,
  noiseReduction: 0,
};

export type GradingSource = 'ai' | 'style' | 'manual' | 'neutral';

export interface GradingPlan {
  id: string;
  photoId: string;
  schemaVersion: number;
  params: GradingParams;
  source: GradingSource;
  styleName: string | null;
  styleReason: string | null;
  provider: string | null;
  model: string | null;
  contentHash: string | null;
  usage: TokenUsage | null;
  applied?: boolean;
  createdAt: string;
}

export interface CropRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface CropPlan {
  id: string;
  photoId: string;
  x: number;
  y: number;
  width: number;
  height: number;
  aspect: string;
  reason: string;
  confidence: number | null;
  source: 'ai' | 'manual';
  contentHash: string | null;
  usage: TokenUsage | null;
  applied?: boolean;
  createdAt: string;
}

export interface ScoreSourceMeta {
  provider: string | null;
  model: string | null;
  promptVersion: string | null;
  usage: TokenUsage | null;
  createdAt: string;
}

export interface TokenUsage {
  promptTokens: number | null;
  completionTokens: number | null;
  totalTokens: number | null;
  costUsd: number | null;
  /** actual = provider returned usage; unknown = provider omitted it */
  source: 'actual' | 'unknown';
  raw?: unknown;
}

export interface LocalScoreDetails {
  metrics: {
    laplacianVariance: number;
    edgeDensity: number;
    meanLuma: number;
    contrast: number;
    highlightClipRatio: number;
    shadowClipRatio: number;
    colorCast: number;
    entropy: number;
    width: number;
    height: number;
  };
  checks: LocalScoreCheck[];
  algorithmVersion: string;
  thresholdHash: string;
  analysisMaxEdge: number;
}

export interface LocalScoreCheck {
  id: string;
  label: string;
  metric: number;
  threshold: number;
  passed: boolean;
  deduction: number;
  message: string;
}

export interface LocalScore {
  photoId: string;
  score: number;
  details: LocalScoreDetails;
  contentHash: string;
  createdAt: string;
  stale?: boolean;
}

export interface AiScore {
  photoId: string;
  score: number;
  reason: string;
  dimensions: Record<string, number>;
  contentHash: string;
  provider: string;
  model: string;
  promptVersion: string;
  usage: TokenUsage | null;
  createdAt: string;
  stale?: boolean;
  cached?: boolean;
}

export interface ManualScore {
  photoId: string;
  score: number;
  note: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface Tag {
  id: number;
  photoId: string;
  name: string;
  source: 'ai' | 'manual';
  createdAt: string;
}

export interface LocalScoreThresholds {
  /** 归一化分析图上的 Laplacian 方差下限。 */
  blurVarianceMin: number;
  /** 有效边缘像素占比下限。 */
  edgeDensityMin: number;
  /** 高光（亮度 >= 0.98）裁切比例上限。 */
  highlightClipMax: number;
  /** 暗部（亮度 <= 0.02）裁切比例上限。 */
  shadowClipMax: number;
  /** 严重过曝（亮度 >= 0.995）比例上限。 */
  severeHighlightClipMax: number;
  /** 严重欠曝（亮度 <= 0.005）比例上限。 */
  severeShadowClipMax: number;
  /** 平均亮度合理区间。 */
  meanLumaMin: number;
  meanLumaMax: number;
  /** 亮度标准差下限。 */
  contrastMin: number;
  /** 通道均值最大偏差（0..1）。 */
  colorCastMax: number;
  /** 64 桶亮度熵下限。 */
  entropyMin: number;
  /** 分析图最长边（像素）。分辨率归一化，避免缩放失真。 */
  analysisMaxEdge: number;
}

export const DEFAULT_LOCAL_THRESHOLDS: LocalScoreThresholds = {
  blurVarianceMin: 95,
  edgeDensityMin: 0.012,
  highlightClipMax: 0.03,
  shadowClipMax: 0.03,
  severeHighlightClipMax: 0.10,
  severeShadowClipMax: 0.10,
  meanLumaMin: 0.18,
  meanLumaMax: 0.82,
  contrastMin: 0.10,
  colorCastMax: 0.12,
  entropyMin: 3.0,
  analysisMaxEdge: 1024,
};

export interface ProviderSettings {
  baseUrl: string;
  model: string;
  timeoutMs: number;
  concurrency: number;
  /** OpenCode Go 要求稳定会话 ID（x-opencode-session）。 */
  sessionId?: string;
  /** 豆包桌面版可执行文件路径（仅 doubao）。 */
  exePath?: string;
  /** 豆包 CDP 调试端口（仅 doubao）。 */
  cdpPort?: number;
  /** 豆包未以调试端口运行时是否自动重启桌面版（仅 doubao）。 */
  autoRestart?: boolean;
}

export const DOUBAO_DESKTOP_MODEL = '豆包桌面版';

export interface AiSettings {
  activeProvider: ProviderId;
  providers: Record<ProviderId, ProviderSettings>;
  maxRetries: number;
}

export interface ExportSettings {
  format: 'jpeg' | 'png' | 'webp';
  quality: number;
  defaultDir: string;
}

export interface LightroomSettings {
  /** 用户选择的 Lightroom 版本标签；空表示未选择。 */
  version: string;
  /** 用户明确授权的预设目录；空表示未选择。 */
  presetDir: string;
}

export interface TaskSettings {
  imageConcurrency: number;
  aiConcurrency: number;
}

export interface AppSettings {
  localScore: LocalScoreThresholds;
  ai: AiSettings;
  export: ExportSettings;
  lightroom: LightroomSettings;
  tasks: TaskSettings;
}

export const DEFAULT_SETTINGS: AppSettings = {
  localScore: DEFAULT_LOCAL_THRESHOLDS,
  ai: {
    activeProvider: 'doubao',
    providers: {
      opencode: {
        baseUrl: 'https://opencode.ai/inference/go',
        model: 'claude-haiku-5-5',
        timeoutMs: 90_000,
        concurrency: 2,
        sessionId: 'ai-photo-assistant-local',
      },
      doubao: {
        baseUrl: '',
        model: DOUBAO_DESKTOP_MODEL,
        timeoutMs: 180_000,
        concurrency: 1,
        exePath: 'D:\\Doubao\\app\\Doubao.exe',
        cdpPort: 9333,
        autoRestart: true,
      },
    },
    maxRetries: 2,
  },
  export: {
    format: 'jpeg',
    quality: 92,
    defaultDir: '',
  },
  lightroom: {
    version: '',
    presetDir: '',
  },
  tasks: {
    imageConcurrency: 2,
    aiConcurrency: 2,
  },
};

export type PhotoView = 'all' | 'uncolored' | 'colored';
export type ScoreKind = 'effective' | 'local' | 'ai';

export type CameraLookMode =
  | 'auto'
  | 'neutral'
  | 'standard'
  | 'landscape'
  | 'portrait'
  | 'vivid'
  | 'monochrome';

export const CAMERA_LOOK_MODES: CameraLookMode[] = [
  'auto',
  'neutral',
  'standard',
  'landscape',
  'portrait',
  'vivid',
  'monochrome',
];

export interface CameraLook {
  lut: [number[], number[], number[]];
  source: 'embedded-jpeg';
  cameraModel: string | null;
  orientation: number;
  version: 'camera-lut-v1';
  createdAt: string;
}

export interface Photo {
  id: string;
  path: string;
  filename: string;
  ext: string;
  contentHash: string;
  fileSize: number;
  width: number | null;
  height: number | null;
  orientation: number | null;
  importedAt: string;
  updatedAt: string;
  missing: boolean;
  colored: boolean;
  cameraMake: string | null;
  cameraModel: string | null;
  cameraLook: CameraLookMode;
  appliedPlanId: string | null;
  appliedCropPlanId: string | null;
  localScore: LocalScore | null;
  aiScore: AiScore | null;
  manualScore: ManualScore | null;
  effectiveScore: number | null;
  tags: Tag[];
  appliedPlan: GradingPlan | null;
  appliedCrop: CropPlan | null;
  matchedTags?: string[];
}

export interface PhotoListQuery {
  view?: PhotoView;
  search?: string;
  scoreKind?: ScoreKind;
  minScore?: number;
  tag?: string;
  albumId?: string;
  sort?: 'score-desc' | 'score-asc' | 'name' | 'newest' | 'imported';
  limit?: number;
  offset?: number;
}

export interface Album {
  id: string;
  name: string;
  photoCount: number;
  coverPhotoId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface PhotoListResult {
  items: Photo[];
  total: number;
  counts: { all: number; uncolored: number; colored: number };
}

export interface ExportBatch {
  id: string;
  kind: ExportKind;
  outputDir: string;
  format: string;
  quality: number;
  status: string;
  total: number;
  succeeded: number;
  failed: number;
  createdAt: string;
  finishedAt: string | null;
  caption: Caption | null;
}

export type ExportKind = 'grading' | 'crop' | 'combined';

export interface ExportItem {
  id: number;
  exportId: string;
  photoId: string;
  status: 'pending' | 'success' | 'failed' | 'not_ready' | 'skipped';
  outputPath: string | null;
  error: string | null;
  planId: string | null;
  cropPlanId: string | null;
}

export interface Caption {
  id: string;
  exportId: string;
  text: string | null;
  status: 'pending' | 'ready' | 'error';
  provider: string | null;
  model: string | null;
  usage: TokenUsage | null;
  error: string | null;
  edited: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface StyleRecommendation {
  photographer: string;
  style: string;
  reason: string;
  params: GradingParams;
  warnings?: string[];
}

export interface StyleRecommendationResult {
  id: string;
  photoId: string;
  theme: string;
  certainty: number;
  recommendations: StyleRecommendation[];
  provider: string;
  model: string;
  usage: TokenUsage | null;
  createdAt: string;
}

export type JobType =
  | 'local-score'
  | 'ai-score'
  | 'ai-tags'
  | 'ai-grading'
  | 'ai-crop'
  | 'ai-style'
  | 'export'
  | 'import'
  | 'ai-caption';

export type JobStatus = 'queued' | 'running' | 'completed' | 'failed' | 'cancelled';

export interface JobItem {
  id: number;
  jobId: string;
  photoId: string | null;
  status: string;
  error: string | null;
  result: unknown;
  createdAt: string;
  finishedAt: string | null;
}

export interface Job {
  id: string;
  type: JobType;
  status: JobStatus;
  total: number;
  completed: number;
  succeeded: number;
  failed: number;
  cancelled: boolean;
  options: Record<string, unknown>;
  createdAt: string;
  finishedAt: string | null;
  items: JobItem[];
}

export interface ProviderConfigPublic extends ProviderSettings {
  provider: ProviderId;
  apiKeyConfigured: boolean;
}

export interface AiTaskImage {
  buffer: Buffer;
  mime: string;
  width: number;
  height: number;
}
