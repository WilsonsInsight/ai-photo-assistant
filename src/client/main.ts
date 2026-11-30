import {
  api,
  apiDelete,
  apiPatch,
  apiPost,
  apiPut,
  ApiError,
  fetchPreview,
} from './api';
import {
  $,
  $input,
  $select,
  copyText,
  debounce,
  downloadUrl,
  escapeHtml,
  fileSize,
  formatDate,
  formatNumber,
  formatPercent,
  toast,
  usageText,
} from './dom';
import type {
  AiScore,
  Album,
  AppSettings,
  Caption,
  CropPlan,
  ExportBatch,
  ExportItem,
  GradingParams,
  GradingPlan,
  Job,
  LocalScore,
  LocalScoreDetails,
  ManualScore,
  Photo,
  ProviderId,
  ProviderSettings,
  ScoreKind,
  StyleRecommendationResult,
  Tag,
  TokenUsage,
} from '../domain/types';
import { NEUTRAL_GRADING_PARAMS } from '../domain/types';

interface PublicProvider extends ProviderSettings {
  provider: ProviderId;
  kind?: 'http' | 'desktop';
  ready?: boolean;
  desktopReady?: boolean;
  apiKeyConfigured: boolean;
}

interface PublicSettings extends Omit<AppSettings, 'ai'> {
  ai: Omit<AppSettings['ai'], 'providers'> & {
    providers: Record<ProviderId, PublicProvider>;
  };
  thresholdHash: string;
}

interface PhotoDetail {
  photo: Photo;
  plans: GradingPlan[];
  cropPlans: CropPlan[];
  styleRecommendations: StyleRecommendationResult[];
}

interface PhotoListResult {
  items: Photo[];
  total: number;
  counts: { all: number; uncolored: number; colored: number };
}

interface Preflight {
  provider: ProviderId;
  model: string;
  kind?: 'http' | 'desktop';
  ready?: boolean;
  detail?: string;
  apiKeyConfigured: boolean;
  concurrency: number;
  photoCount: number;
  note: string;
}

interface ImportReport {
  scanned: number;
  imported: number;
  updated: number;
  skippedUnsupported: Array<{ file: string; reason: string }>;
  failed: Array<{ file: string; error: string }>;
  photos: string[];
}

interface SystemStatus {
  dataDir: string;
  photoCounts: { all: number; missing: number; colored: number };
  ai: {
    activeProvider: ProviderId;
    model: string;
    kind?: 'http' | 'desktop';
    ready?: boolean;
    detail?: string;
    apiKeyConfigured: boolean;
  };
  lightroom: { version: string; presetDir: string };
  capabilities: { rawDecoding: boolean; supportedInput: string[]; output: string[]; outputColorSpace: string };
}

const PARAM_DEFS: Array<{ key: keyof GradingParams; label: string; min: number; max: number; step: number }> = [
  { key: 'exposure', label: '曝光 (EV)', min: -2, max: 2, step: 0.05 },
  { key: 'contrast', label: '对比度', min: -100, max: 100, step: 1 },
  { key: 'highlights', label: '高光', min: -100, max: 100, step: 1 },
  { key: 'shadows', label: '阴影', min: -100, max: 100, step: 1 },
  { key: 'whites', label: '白色', min: -100, max: 100, step: 1 },
  { key: 'blacks', label: '黑色', min: -100, max: 100, step: 1 },
  { key: 'temperature', label: '色温', min: -100, max: 100, step: 1 },
  { key: 'tint', label: '色调', min: -100, max: 100, step: 1 },
  { key: 'vibrance', label: '自然饱和度', min: -100, max: 100, step: 1 },
  { key: 'saturation', label: '饱和度', min: -100, max: 100, step: 1 },
  { key: 'clarity', label: '清晰度', min: -100, max: 100, step: 1 },
  { key: 'dehaze', label: '去雾', min: -100, max: 100, step: 1 },
  { key: 'sharpness', label: '锐化', min: 0, max: 100, step: 1 },
  { key: 'noiseReduction', label: '降噪', min: 0, max: 100, step: 1 },
];

const THRESHOLD_DEFS: Array<{ key: string; label: string; step: number; min: number; max: number }> = [
  { key: 'blurVarianceMin', label: '模糊阈值（Laplacian 方差）', step: 1, min: 0, max: 20000 },
  { key: 'edgeDensityMin', label: '有效边缘密度下限', step: 0.001, min: 0, max: 0.5 },
  { key: 'highlightClipMax', label: '高光裁切比例上限', step: 0.001, min: 0, max: 1 },
  { key: 'shadowClipMax', label: '暗部裁切比例上限', step: 0.001, min: 0, max: 1 },
  { key: 'severeHighlightClipMax', label: '严重高光裁切上限', step: 0.001, min: 0, max: 1 },
  { key: 'severeShadowClipMax', label: '严重暗部裁切上限', step: 0.001, min: 0, max: 1 },
  { key: 'meanLumaMin', label: '平均亮度下限', step: 0.01, min: 0, max: 1 },
  { key: 'meanLumaMax', label: '平均亮度上限', step: 0.01, min: 0, max: 1 },
  { key: 'contrastMin', label: '对比度下限', step: 0.005, min: 0, max: 1 },
  { key: 'colorCastMax', label: '色偏上限', step: 0.005, min: 0, max: 1 },
  { key: 'entropyMin', label: '亮度信息熵下限', step: 0.1, min: 0, max: 6 },
  { key: 'analysisMaxEdge', label: '分析图最长边（像素）', step: 1, min: 256, max: 2048 },
];

const PROVIDER_LABELS: Record<ProviderId, string> = {
  opencode: 'OpenCode Go',
  doubao: '豆包桌面版',
};

const RAW_EXTENSIONS = new Set([
  '.cr2', '.cr3', '.crw', '.nef', '.nrw', '.arw', '.srf', '.sr2', '.arq', '.dng',
  '.raf', '.orf', '.ori', '.rw2', '.rwl', '.pef', '.srw', '.raw', '.3fr', '.fff',
  '.erf', '.kdc', '.dcr', '.dcs', '.mrw', '.mos', '.iiq', '.mef', '.x3f', '.ari',
]);

const CAMERA_LOOK_LABELS: Record<string, string> = {
  auto: '相机匹配',
  neutral: '中性（移除相机外观）',
  standard: '标准',
  landscape: '风景',
  portrait: '人像',
  vivid: '鲜艳',
  monochrome: '黑白',
};

const SOURCE_LABELS: Record<GradingPlan['source'], string> = {
  ai: 'AI 方案',
  style: '风格方案',
  manual: '手动方案',
  neutral: '中性方案',
};

const state = {
  view: 'all' as 'all' | 'uncolored' | 'colored',
  albumId: null as string | null,
  albums: [] as Album[],
  search: '',
  scoreKind: 'effective' as ScoreKind,
  minScore: '' as string,
  sort: 'newest' as string,
  photos: [] as Photo[],
  total: 0,
  counts: { all: 0, uncolored: 0, colored: 0 },
  selected: new Set<string>(),
  currentId: null as string | null,
  detail: null as PhotoDetail | null,
  settings: null as PublicSettings | null,
  status: null as SystemStatus | null,
  previewMode: 'base' as 'base' | 'adjusted' | 'crop',
  previewCropApplied: false,
  previewLoading: false,
  previewAbort: null as AbortController | null,
  showCropOverlay: true,
  previewUrl: null as string | null,
  selectedPlanId: null as string | null,
  selectedCropPlanId: null as string | null,
  gradingDraft: { ...NEUTRAL_GRADING_PARAMS } as GradingParams,
  viewerOpen: false,
  viewerMode: 'base' as 'base' | 'adjusted' | 'crop',
  viewerZoom: 'fit' as 'fit' | 'actual',
  viewerPhotoId: null as string | null,
  viewerUrl: null as string | null,
  viewerAbort: null as AbortController | null,
  aiBusy: false,
  jobTimer: null as number | null,
  activeJobId: null as string | null,
  activeJob: null as Job | null,
  lastExportId: null as string | null,
  exportTargets: [] as string[],
  exportBatchTimer: null as number | null,
};

function settings(): PublicSettings {
  if (!state.settings) throw new Error('设置尚未加载');
  return state.settings;
}

function currentDetail(): PhotoDetail | null {
  return state.detail;
}

function targetIds(): string[] {
  if (state.selected.size > 0) return [...state.selected];
  if (state.currentId) return [state.currentId];
  return [];
}

function photoName(id: string): string {
  const photo = state.photos.find((item) => item.id === id) || state.detail?.photo;
  return photo && photo.id === id ? photo.filename : id.slice(0, 8);
}

function effectiveScore(photo: Photo): number | null {
  return photo.manualScore?.score ?? photo.aiScore?.score ?? photo.localScore?.score ?? null;
}

function scoreKindLabel(kind: ScoreKind): string {
  return kind === 'ai' ? 'AI' : kind === 'local' ? '本地' : '综合';
}

function isGradingNeutral(params: GradingParams): boolean {
  return PARAM_DEFS.every((def) => Math.abs(params[def.key] - NEUTRAL_GRADING_PARAMS[def.key]) < 1e-6);
}

function cloneParams(params: GradingParams): GradingParams {
  return { ...params };
}

function formatUsage(usage: TokenUsage | null | undefined): string {
  return usageText(usage);
}

function isRawPhoto(photo: Photo): boolean {
  return RAW_EXTENSIONS.has(photo.ext.toLowerCase());
}

function cameraLookLabel(photo: Photo): string {
  const mode = photo.cameraLook || 'auto';
  if (isRawPhoto(photo)) {
    if (mode === 'auto') return `相机匹配${photo.cameraModel ? ` · ${photo.cameraModel}` : ''}`;
    return CAMERA_LOOK_LABELS[mode] || mode;
  }
  if (mode === 'auto') return '文件内嵌（相机 JPEG）';
  return `叠加：${CAMERA_LOOK_LABELS[mode] || mode}`;
}

function cameraLookOptions(photo: Photo): string {
  const raw = isRawPhoto(photo);
  const current = photo.cameraLook || 'auto';
  const modes = ['auto', 'neutral', 'standard', 'landscape', 'portrait', 'vivid', 'monochrome'];
  return modes
    .map((mode) => {
      let label = CAMERA_LOOK_LABELS[mode] || mode;
      if (mode === 'auto') label = raw ? '相机匹配（机内 JPEG 校准）' : '文件内嵌相机外观（不额外叠加）';
      if (mode === 'neutral') label = raw ? '中性（移除相机外观）' : '中性（JPEG 内嵌外观无法无损移除）';
      const disabled = !raw && (mode === 'neutral');
      return `<option value="${mode}" ${current === mode ? 'selected' : ''} ${disabled ? 'disabled' : ''}>${escapeHtml(label)}</option>`;
    })
    .join('');
}

function renderCounts(): void {
  $('#countAll').textContent = String(state.counts.all);
  $('#countUncolored').textContent = String(state.counts.uncolored);
  $('#countColored').textContent = String(state.counts.colored);
}

function renderSelectionBar(): void {
  const bar = $('#selectionBar');
  if (state.selected.size === 0) {
    bar.classList.add('hidden');
    return;
  }
  bar.classList.remove('hidden');
  $('#selectionText').textContent = `已选 ${state.selected.size} 张`;
  $('#albumSelectionActions').classList.toggle('hidden', !state.albumId);
}

function currentAlbum(): Album | null {
  return state.albumId ? state.albums.find((album) => album.id === state.albumId) || null : null;
}

function renderAlbums(): void {
  const container = $('#albumList');
  if (state.albums.length === 0) {
    container.innerHTML = '<p class="hint">还没有相册，点“+ 新建”。</p>';
    return;
  }
  container.innerHTML = state.albums
    .map((album) => {
      const active = state.albumId === album.id;
      const cover = album.coverPhotoId
        ? `<img class="album-cover" loading="lazy" src="/api/photos/${album.coverPhotoId}/thumbnail?maxEdge=80" alt="" />`
        : '<span class="album-cover"></span>';
      return `<div class="album-row ${active ? 'active' : ''}">
        <button class="album-main ${active ? 'active' : ''}" data-album="${album.id}" title="${escapeHtml(album.name)}">
          ${cover}
          <span class="album-name">${escapeHtml(album.name)}</span>
          <span class="album-count">${album.photoCount}</span>
        </button>
        <button class="album-action" data-album-rename="${album.id}" title="重命名">✎</button>
        <button class="album-action" data-album-delete="${album.id}" title="删除相册（不删除照片）">×</button>
      </div>`;
    })
    .join('');
}

async function loadAlbums(): Promise<void> {
  const result = await api<{ items: Album[] }>('/api/albums');
  state.albums = result.items;
  if (state.albumId && !state.albums.some((album) => album.id === state.albumId)) {
    state.albumId = null;
  }
  renderAlbums();
}

async function selectAlbum(albumId: string | null): Promise<void> {
  state.albumId = albumId;
  state.search = '';
  $input('searchInput').value = '';
  if (albumId) {
    document.querySelectorAll('#views .view').forEach((node) => node.classList.remove('active'));
  } else {
    document.querySelectorAll('#views .view').forEach((node) => {
      node.classList.toggle('active', (node as HTMLElement).dataset.view === state.view);
    });
  }
  renderAlbums();
  resetFilters();
  await loadPhotos();
}

async function createAlbum(name: string, addCurrent: boolean): Promise<Album> {
  const album = await apiPost<Album>('/api/albums', { name });
  const ids = addCurrent ? targetIds() : [];
  if (ids.length > 0) await apiPost(`/api/albums/${album.id}/photos`, { photoIds: ids });
  await loadAlbums();
  return album;
}

async function addSelectionToAlbum(): Promise<void> {
  const ids = targetIds();
  if (ids.length === 0) {
    toast('请选择照片', 'error');
    return;
  }
  await loadAlbums();
  const select = $select('albumSelect');
  select.innerHTML = state.albums
    .map((album) => `<option value="${album.id}">${escapeHtml(album.name)}（${album.photoCount}）</option>`)
    .join('');
  $input('newAlbumNameInput').value = '';
  $('#albumDialogInfo').textContent = `将把 ${ids.length} 张照片加入相册。可新建相册；不会移动原图。`;
  ($('albumDialog') as HTMLDialogElement).showModal();
}

async function submitAlbumDialog(): Promise<void> {
  const ids = targetIds();
  const newName = $input('newAlbumNameInput').value.trim();
  let albumId = $select('albumSelect').value;
  if (!newName && !albumId) {
    toast('请选择相册或输入新相册名称', 'error');
    return;
  }
  try {
    if (newName) {
      const album = await apiPost<Album>('/api/albums', { name: newName });
      albumId = album.id;
    }
    const result = await apiPost<{ added: number; album: Album }>(`/api/albums/${albumId}/photos`, {
      photoIds: ids,
    });
    ($('albumDialog') as HTMLDialogElement).close();
    await loadAlbums();
    toast(`已加入「${result.album.name}」，新增 ${result.added} 张`, 'ok');
    if (state.albumId === albumId) resetFilters();
    await loadPhotos();
  } catch (error) {
    toast(error instanceof Error ? error.message : String(error), 'error');
  }
}

async function removeSelectionFromAlbum(): Promise<void> {
  if (!state.albumId) return;
  const ids = targetIds();
  if (ids.length === 0) return;
  await apiPost(`/api/albums/${state.albumId}/photos/remove`, { photoIds: ids });
  toast(`已从相册移除 ${ids.length} 张照片（原图与编辑保留）`, 'ok');
  resetFilters();
  await Promise.all([loadAlbums(), loadPhotos(), loadStatus()]);
}

function renderGrid(): void {
  const grid = $('#grid');
  grid.innerHTML = state.photos
    .map((photo) => {
      const selected = state.selected.has(photo.id);
      const tags = photo.tags.slice(0, 6);
      const matched = new Set(photo.matchedTags || []);
      const scoreBadges = [
        photo.localScore
          ? `<span class="score-badge local ${photo.localScore.stale ? 'stale' : ''}" title="本地技术评分${photo.localScore.stale ? '（缓存已过期）' : ''}">本地 <b>${photo.localScore.score}</b></span>`
          : '',
        photo.aiScore
          ? `<span class="score-badge ai ${photo.aiScore.stale ? 'stale' : ''}" title="AI 美学评分${photo.aiScore.stale ? '（内容已变化，缓存过期）' : ''}">AI <b>${photo.aiScore.score}</b></span>`
          : '',
        photo.manualScore
          ? `<span class="score-badge manual" title="人工评分（优先）">人工 <b>${photo.manualScore.score}</b></span>`
          : '',
      ].join('');
      return `<article class="card ${selected ? 'current' : ''} ${photo.missing ? 'missing' : ''}" data-photo="${photo.id}">
        <div class="card-thumb">
          <img loading="lazy" src="/api/photos/${photo.id}/thumbnail?v=${photo.contentHash}-thumb2" alt="${escapeHtml(photo.filename)}" />
          <span class="thumb-view">查看大图</span>
          <label class="card-check" title="选择">
            <input type="checkbox" data-select="${photo.id}" ${selected ? 'checked' : ''} />
          </label>
          <div class="card-flags">
            ${photo.missing ? '<span class="flag missing-flag">缺失</span>' : ''}
            <span class="flag ${photo.colored ? 'colored' : ''}">${photo.colored ? '已调色' : '未调色'}</span>
            ${photo.appliedCrop ? '<span class="flag cropped">已裁切</span>' : ''}
          </div>
        </div>
        <div class="card-body">
          <span class="card-name" title="${escapeHtml(photo.path)}">${escapeHtml(photo.filename)}</span>
          <div class="score-row">${scoreBadges || '<span class="score-badge">未评分</span>'}</div>
          <div class="tag-row">
            ${tags
              .map(
                (tag) =>
                  `<span class="tag-mini ${tag.source === 'manual' ? 'manual' : ''} ${matched.has(tag.name) ? 'match' : ''}" data-tag="${escapeHtml(tag.name)}" title="${tag.source === 'manual' ? '人工标签' : 'AI 标签'}，点击筛选">${escapeHtml(tag.name)}</span>`,
              )
              .join('')}
          </div>
        </div>
      </article>`;
    })
    .join('');
  grid.querySelectorAll('img').forEach((img) => {
    img.addEventListener('error', () => {
      img.style.visibility = 'hidden';
    });
  });
  const album = currentAlbum();
  const emptyTitle = document.getElementById('emptyTitle');
  const emptyText = document.getElementById('emptyText');
  const emptyImport = document.getElementById('emptyImport');
  if (state.photos.length === 0 && album) {
    if (emptyTitle) emptyTitle.textContent = '相册为空';
    if (emptyText) emptyText.textContent = '在“全部照片”中选择照片，点击“加入相册”即可把一组照片放到这里；不会移动原图。';
    emptyImport?.classList.add('hidden');
  } else {
    if (emptyTitle) emptyTitle.textContent = '照片库为空';
    if (emptyText) emptyText.textContent = '导入一个包含 JPEG / PNG / WebP / TIFF / RAW 的文件夹。原图不会被移动或修改。';
    emptyImport?.classList.remove('hidden');
  }
  $('#emptyState').classList.toggle('hidden', state.photos.length > 0);
  $('#gridSummary').textContent = state.photos.length
    ? `${album ? `相册：${album.name} · ` : ''}显示 ${state.photos.length} / ${state.total} 张 · ${scoreKindLabel(state.scoreKind)}分排序`
    : state.total
      ? `0 / ${state.total}`
      : album
        ? `相册「${album.name}」为空`
        : '';
  $('#loadMore').classList.toggle('hidden', state.photos.length >= state.total);
  renderSelectionBar();
}

async function loadPhotos(append = false): Promise<void> {
  const params = new URLSearchParams();
  params.set('view', state.view);
  if (state.search.trim()) params.set('search', state.search.trim());
  params.set('scoreKind', state.scoreKind);
  if (state.minScore) params.set('minScore', state.minScore);
  if (state.albumId) params.set('albumId', state.albumId);
  params.set('sort', state.sort);
  params.set('limit', '240');
  params.set('offset', append ? String(state.photos.length) : '0');
  const result = await api<PhotoListResult>(`/api/photos?${params.toString()}`);
  state.photos = append ? [...state.photos, ...result.items] : result.items;
  state.total = result.total;
  state.counts = result.counts;
  const existing = new Set(state.photos.map((photo) => photo.id));
  for (const id of [...state.selected]) {
    if (!existing.has(id)) state.selected.delete(id);
  }
  renderCounts();
  renderGrid();
}

async function loadStatus(): Promise<void> {
  const status = await api<SystemStatus>('/api/system/status');
  state.status = status;
  const ready = status.ai.ready ?? status.ai.apiKeyConfigured;
  const stateText =
    status.ai.kind === 'desktop'
      ? ready
        ? '桌面版就绪'
        : '桌面版未就绪'
      : ready
        ? '已配置 Key'
        : '未配置 Key';
  $('#statusLine').textContent = `全部 ${status.photoCounts.all} 张 · 缺失 ${status.photoCounts.missing} · ${PROVIDER_LABELS[status.ai.activeProvider]} ${stateText}`;
}

async function loadSettings(): Promise<void> {
  state.settings = await api<PublicSettings>('/api/settings');
  if (!state.settings.export.defaultDir && state.settings.lightroom.presetDir) {
    // No default export directory is fine; the dialog asks the user.
  }
  renderSettingsForm();
}

function renderSettingsForm(): void {
  const s = settings();
  $('#thresholdFields').innerHTML = THRESHOLD_DEFS.map((def) => {
    const value = (s.localScore as unknown as Record<string, number>)[def.key];
    return `<label>${escapeHtml(def.label)}<input id="th-${def.key}" type="number" step="${def.step}" min="${def.min}" max="${def.max}" value="${value}" /></label>`;
  }).join('');
  $select('activeProvider').value = s.ai.activeProvider;
  $input('maxRetries').value = String(s.ai.maxRetries);
  $input('imageConcurrency').value = String(s.tasks.imageConcurrency);
  $input('aiConcurrency').value = String(s.tasks.aiConcurrency);
  $select('defaultFormat').value = s.export.format;
  $input('defaultQuality').value = String(s.export.quality);
  $input('defaultExportDir').value = s.export.defaultDir;
  $input('lightroomVersion').value = s.lightroom.version;
  $input('lightroomDir').value = s.lightroom.presetDir;
  const doubao = s.ai.providers.doubao;
  const opencode = s.ai.providers.opencode;
  const doubaoReady = Boolean(doubao.ready ?? doubao.desktopReady);
  $('#providerFields').innerHTML = `
    <div class="provider-card" data-provider-card="doubao">
      <h4>豆包桌面版 <span class="pill ${doubaoReady ? 'applied' : ''}">${doubaoReady ? '路径已检测' : '路径未检测'}</span></h4>
      <p class="hint">直接驱动本机豆包桌面版：通过 CDP 打开新对话、上传分析图、读取 JSON 回复。不需要 API Key；桌面版不返回 Token 用量。</p>
      <label>豆包可执行文件
        <div class="input-row">
          <input id="provider-doubao-exePath" type="text" value="${escapeHtml(doubao.exePath || '')}" />
          <button type="button" data-act="detect-doubao">检测</button>
        </div>
      </label>
      <div class="form-grid">
        <label>CDP 调试端口<input id="provider-doubao-cdpPort" type="number" min="1" max="65535" value="${doubao.cdpPort || 9333}" /></label>
        <label>回复超时 (ms)<input id="provider-doubao-timeout" type="number" min="60000" max="600000" value="${doubao.timeoutMs}" /></label>
      </div>
      <label class="inline-check"><input id="provider-doubao-autoRestart" type="checkbox" ${doubao.autoRestart !== false ? 'checked' : ''} /> 豆包未以调试端口运行时自动重启桌面版（会关闭当前豆包窗口）</label>
      <div class="key-status">单会话通道；批量任务会串行执行。图片会上传到当前登录的豆包账号。</div>
    </div>
    <div class="provider-card" data-provider-card="opencode">
      <h4>OpenCode Go <span class="pill ${opencode.apiKeyConfigured ? 'applied' : ''}">${opencode.apiKeyConfigured ? 'Key 已配置' : 'Key 未配置'}</span></h4>
      <label>Base URL<input id="provider-opencode-baseUrl" type="text" value="${escapeHtml(opencode.baseUrl)}" /></label>
      <label>模型
        <div class="input-row">
          <input id="provider-opencode-model" type="text" list="opencode-models" value="${escapeHtml(opencode.model)}" />
          <button type="button" data-act="refresh-models">刷新模型</button>
        </div>
        <datalist id="opencode-models"></datalist>
      </label>
      <p class="hint">模型列表通过 OpenCode Go 的 /v1/models 获取；请选择支持图片输入的模型。</p>
      <div class="form-grid">
        <label>超时 (ms)<input id="provider-opencode-timeout" type="number" min="1000" max="600000" value="${opencode.timeoutMs}" /></label>
        <label>并发<input id="provider-opencode-concurrency" type="number" min="1" max="8" value="${opencode.concurrency}" /></label>
      </div>
      <label>会话 ID（x-opencode-session）<input id="provider-opencode-session" type="text" value="${escapeHtml(opencode.sessionId || '')}" /></label>
      <label>API Key（留空保持不变）<input id="provider-opencode-key" type="password" autocomplete="off" placeholder="${opencode.apiKeyConfigured ? '已配置，不回显' : '粘贴 API Key'}" /></label>
      ${opencode.apiKeyConfigured ? `<label class="inline-check"><input id="provider-opencode-clear" type="checkbox" /> 清除已保存的 Key</label>` : ''}
      <div class="key-status">${opencode.apiKeyConfigured ? '已使用 DPAPI/本地密钥加密保存' : '未保存密钥'}</div>
    </div>`;
  $('#settingsStatus').textContent = `阈值哈希：${s.thresholdHash.slice(0, 12)}… · 数据目录：${state.status?.dataDir || '—'}`;
}

function renderInspector(): void {
  const detail = currentDetail();
  const empty = $('#inspectorEmpty');
  const body = $('#inspectorBody');
  if (!detail) {
    empty.classList.remove('hidden');
    body.classList.add('hidden');
    return;
  }
  empty.classList.add('hidden');
  body.classList.remove('hidden');
  const photo = detail.photo;
  const appliedPlan = photo.appliedPlan || detail.plans.find((plan) => plan.id === photo.appliedPlanId) || null;
  const appliedCrop = photo.appliedCrop || detail.cropPlans.find((plan) => plan.id === photo.appliedCropPlanId) || null;
  const local = photo.localScore;
  const ai = photo.aiScore;
  const manual = photo.manualScore;
  const planOptions = detail.plans.length
    ? detail.plans
        .map((plan) => {
          const applied = appliedPlan?.id === plan.id;
          return `<div class="plan-card ${applied ? 'applied' : ''}">
            <div class="plan-head">
              <span class="plan-title">${SOURCE_LABELS[plan.source]}${plan.styleName ? ` · ${escapeHtml(plan.styleName)}` : ''}</span>
              <span class="plan-meta">${formatDate(plan.createdAt)}</span>
            </div>
            <div class="plan-meta">${plan.provider ? `${escapeHtml(plan.provider)} / ${escapeHtml(plan.model || '')}` : '本地保存'}${applied ? ' · 已应用' : ''}</div>
            ${plan.styleReason ? `<div class="plan-reason">${escapeHtml(plan.styleReason)}</div>` : ''}
            <div class="usage">${formatUsage(plan.usage)}</div>
            <div class="plan-actions">
              <button data-act="plan-preview" data-id="${plan.id}">预览</button>
              <button data-act="plan-apply" data-id="${plan.id}">应用</button>
              <button data-act="plan-export" data-id="${plan.id}">按此方案导出</button>
              <button data-act="plan-xmp" data-id="${plan.id}">下载 XMP</button>
              <button data-act="plan-lr" data-id="${plan.id}">写入 LR 预设目录</button>
            </div>
          </div>`;
        })
        .join('')
    : '<p class="hint">还没有调色方案。可让 AI 生成，或手动调整参数后保存。</p>';
  const cropOptions = detail.cropPlans.length
    ? detail.cropPlans
        .map((plan) => {
          const applied = appliedCrop?.id === plan.id;
          return `<div class="crop-plan ${applied ? 'applied' : ''}">
            <div class="plan-head">
              <span class="plan-title">${plan.source === 'ai' ? 'AI 裁切' : '手动裁切'} · ${escapeHtml(plan.aspect)}</span>
              <span class="plan-meta">${formatDate(plan.createdAt)}${applied ? ' · 已应用' : ''}</span>
            </div>
            <div class="rect">x ${formatPercent(plan.x)} · y ${formatPercent(plan.y)} · 宽 ${formatPercent(plan.width)} · 高 ${formatPercent(plan.height)}${plan.confidence != null ? ` · 置信度 ${formatPercent(plan.confidence)}` : ''}</div>
            <div class="plan-reason">${escapeHtml(plan.reason)}</div>
            <div class="plan-actions">
              <button data-act="crop-preview" data-id="${plan.id}">预览</button>
              <button data-act="crop-apply" data-id="${plan.id}">应用</button>
              <button data-act="crop-export" data-id="${plan.id}">按此方案导出单张</button>
            </div>
          </div>`;
        })
        .join('')
    : '<p class="hint">还没有裁切方案。AI 坐标基于 EXIF 方向校正后的归一化画面。</p>';
  const styleResults = detail.styleRecommendations
    .map(
      (result) => `<div class="style-result">
        <div class="plan-meta">主题：${escapeHtml(result.theme)} · 确定性 ${formatPercent(result.certainty)} · ${formatDate(result.createdAt)}</div>
        ${result.certainty < 0.4 ? '<p class="hint warn">AI 对主题不确定，以下推荐仅作参考。</p>' : ''}
        ${result.recommendations
          .map(
            (recommendation, index) => `<div class="style-card">
              <h4>${escapeHtml(recommendation.photographer)}</h4>
              <div class="style-name">${escapeHtml(recommendation.style)}</div>
              <div class="reason">${escapeHtml(recommendation.reason)}</div>
              ${recommendation.warnings?.length
                ? `<div class="hint warn">${recommendation.warnings.map((warning) => escapeHtml(warning)).join('；')}</div>`
                : ''}
              <div class="plan-actions">
                <button data-act="style-preview" data-result="${result.id}" data-index="${index}">预览参数</button>
                <button data-act="style-apply" data-result="${result.id}" data-index="${index}">保存并应用</button>
              </div>
            </div>`,
          )
          .join('')}
      </div>`,
    )
    .join('');
  const cropForManual = state.selectedCropPlanId
    ? detail.cropPlans.find((plan) => plan.id === state.selectedCropPlanId)
    : appliedCrop;
  const cropX = cropForManual?.x ?? 0.05;
  const cropY = cropForManual?.y ?? 0.05;
  const cropW = cropForManual?.width ?? 0.9;
  const cropH = cropForManual?.height ?? 0.9;
  const tags = photo.tags
    .map(
      (tag) => `<span class="tag-chip ${tag.source}">
        <span class="src">${tag.source === 'manual' ? '人工' : 'AI'}</span>
        <span>${escapeHtml(tag.name)}</span>
        <button data-act="tag-edit" data-id="${tag.id}" title="编辑标签">✎</button>
        <button data-act="tag-delete" data-id="${tag.id}" title="删除标签">×</button>
      </span>`,
    )
    .join('');
  body.innerHTML = `
    <div class="inspector-head">
      <h2>${escapeHtml(photo.filename)}</h2>
      <p>${photo.width || '?'} × ${photo.height || '?'} · ${fileSize(photo.fileSize)} · ${photo.missing ? '<span class="error">原图缺失</span>' : '原图在线'}</p>
    </div>
    <div class="preview-stage" id="previewStage" title="点击查看大图">
      <img id="previewImg" alt="${escapeHtml(photo.filename)}" />
      <div class="crop-overlay hidden" id="cropOverlay"></div>
      <div class="preview-note" id="previewNote">基础外观</div>
      <div class="preview-loading ${state.previewLoading ? '' : 'hidden'}" id="previewLoading">正在渲染预览…</div>
    </div>
    <div class="preview-actions">
      <button data-preview-mode="base" class="${state.previewMode === 'base' ? 'active' : ''}">基础外观</button>
      <button data-preview-mode="adjusted" class="${state.previewMode === 'adjusted' ? 'active' : ''}">调色预览</button>
      <button data-preview-mode="crop" class="${state.previewMode === 'crop' ? 'active' : ''}" ${photo.missing ? 'disabled' : ''}>裁切 + 调色</button>
      <button data-act="preview-viewer" title="打开大图查看器">查看大图</button>
      <button data-act="toggle-overlay">裁切框：${state.showCropOverlay ? '显示' : '隐藏'}</button>
    </div>
    <div class="camera-look">
      <label>相机外观
        <select id="cameraLook" ${photo.missing ? 'disabled' : ''}>${cameraLookOptions(photo)}</select>
      </label>
      <p class="hint">RAW 默认从机内 JPEG 校准相机匹配，再叠加调色；选择“中性”可移除相机外观，选择风景/人像等可改用其他基础风格。JPEG 的相机预设已烘焙，切换风格为额外叠加。</p>
    </div>

    <section class="inspector-section">
      <h3>评分 <button data-act="local-score" ${photo.missing ? 'disabled' : ''}>本地评分</button></h3>
      <div class="score-cards">
        <div class="score-card local"><div class="label">本地技术分</div><div class="value">${local ? local.score : '—'}${local?.stale ? ' <small>过期</small>' : ''}</div></div>
        <div class="score-card ai"><div class="label">AI 美学分</div><div class="value">${ai ? ai.score : '—'}${ai?.stale ? ' <small>过期</small>' : ''}</div></div>
        <div class="score-card manual"><div class="label">人工分（优先）</div><div class="value">${manual ? manual.score : '—'}</div></div>
      </div>
      <p class="hint">当前排序/筛选使用：${scoreKindLabel(state.scoreKind)}。${manual ? '人工评分优先，重新本地或 AI 评分不会覆盖它。' : '人工评分未设置。'}</p>
      <div class="manual-row">
        <input id="manualScoreInput" type="number" min="1" max="10" placeholder="1-10" value="${manual?.score ?? ''}" />
        <input id="manualNoteInput" type="text" placeholder="人工备注（可选）" value="${escapeHtml(manual?.note || '')}" />
        <button data-act="manual-save">保存人工分</button>
        <button data-act="manual-clear" ${manual ? '' : 'disabled'}>清除</button>
      </div>
      ${manual ? `<p class="hint">人工评分更新于 ${formatDate(manual.updatedAt)}，重新本地/AI 评分不会覆盖它。</p>` : ''}
      ${local ? `<details><summary class="hint">本地检测明细</summary>${renderLocalDetails(local.details)}</details>` : ''}
      ${local?.stale ? '<p class="hint warn">本地评分基于旧文件内容或旧阈值，重新评分后更新。</p>' : ''}
      <div class="button-row">
        <button data-act="ai-score" ${photo.missing ? 'disabled' : ''}>AI 评分</button>
      </div>
      ${ai ? `<div class="reason"><b>AI 理由：</b>${escapeHtml(ai.reason)}</div>
        <div class="metrics">${Object.entries(ai.dimensions).map(([key, value]) => `<span>${dimensionLabel(key)} ${value}</span>`).join('')}</div>
        <div class="usage">${escapeHtml(ai.provider)} / ${escapeHtml(ai.model)} · ${formatDate(ai.createdAt)}</div>
        <div class="usage">${formatUsage(ai.usage)}</div>` : '<p class="hint">尚未进行 AI 评分。</p>'}
    </section>

    <section class="inspector-section">
      <h3>标签 <button data-act="ai-tags" ${photo.missing ? 'disabled' : ''}>AI 生成标签</button></h3>
      <div class="tag-list">${tags || '<span class="hint">暂无标签</span>'}</div>
      <div class="add-tag">
        <input id="newTagInput" type="text" placeholder="添加人工标签…" maxlength="40" />
        <button data-act="tag-add">添加</button>
      </div>
      <p class="hint">AI 重新生成只会合并新标签，不会删除或覆盖人工标签。搜索框可直接搜标签。</p>
    </section>

    <section class="inspector-section">
      <h3>调色方案 <button data-act="grading-ai" ${photo.missing ? 'disabled' : ''}>AI 生成调色方案</button></h3>
      <div class="plan-list">${planOptions}</div>
      <h4>参数（${state.selectedPlanId ? '预览方案' : '手动调整'}）</h4>
      <div class="sliders">
        ${PARAM_DEFS.map(
          (def) => `<div class="slider-row">
            <span>${def.label}</span>
            <input type="range" data-param="${def.key}" min="${def.min}" max="${def.max}" step="${def.step}" value="${state.gradingDraft[def.key]}" />
            <span data-val="${def.key}">${formatNumber(state.gradingDraft[def.key], def.step < 0.1 ? 2 : 0)}</span>
          </div>`,
        ).join('')}
      </div>
      <div class="button-row">
        <button data-act="grading-save">保存为手动方案</button>
        <button data-act="grading-apply-current">应用当前参数</button>
        <button data-act="grading-undo" ${photo.appliedPlanId ? '' : 'disabled'}>撤销调色</button>
      </div>
      <p class="hint">${isGradingNeutral(state.gradingDraft) ? `当前调色参数为中性；基础外观仍为${escapeHtml(cameraLookLabel(photo))}。应用中性会恢复为“未调色”。` : '预览与导出使用同一渲染管线、同一份参数和当前相机外观。'}</p>
      <p class="hint" id="lrStatus"></p>
    </section>

    <section class="inspector-section">
      <h3>裁切 <button data-act="crop-ai" ${photo.missing ? 'disabled' : ''}>AI 裁切建议</button></h3>
      <div class="plan-list">${cropOptions}</div>
      <h4>手动裁切（归一化，基于方向校正后画面）</h4>
      <div class="form-grid three">
        <label>X<input id="cropX" type="number" min="0" max="1" step="0.01" value="${cropX}" /></label>
        <label>Y<input id="cropY" type="number" min="0" max="1" step="0.01" value="${cropY}" /></label>
        <label>宽<input id="cropW" type="number" min="0.02" max="1" step="0.01" value="${cropW}" /></label>
        <label>高<input id="cropH" type="number" min="0.02" max="1" step="0.01" value="${cropH}" /></label>
        <label>比例<input id="cropAspect" type="text" value="${escapeHtml(cropForManual?.aspect || '自定义')}" /></label>
        <label>理由<input id="cropReason" type="text" value="${escapeHtml(cropForManual?.reason || '手动裁切')}" /></label>
      </div>
      <div class="button-row">
        <button data-act="crop-save">保存手动裁切</button>
        <button data-act="crop-undo" ${photo.appliedCropPlanId ? '' : 'disabled'}>撤销裁切</button>
      </div>
    </section>

    <section class="inspector-section">
      <h3>摄影师风格 <button data-act="style-ai" ${photo.missing ? 'disabled' : ''}>推荐风格</button></h3>
      ${styleResults || '<p class="hint">AI 会判断主题并给出可执行的调色参数；不抓取或打包外部摄影师作品。</p>'}
    </section>

    <section class="inspector-section">
      <h3>信息</h3>
      <div class="metrics">
        <span>路径</span><span title="${escapeHtml(photo.path)}">${escapeHtml(photo.path)}</span>
        <span>调色状态</span><span>${photo.colored ? '已调色' : '未调色'}</span>
        <span>裁切状态</span><span>${photo.appliedCrop ? '已应用裁切' : '未应用裁切'}</span>
        <span>相机</span><span>${escapeHtml(photo.cameraModel || photo.cameraMake || '未记录')}</span>
        <span>当前外观</span><span>${escapeHtml(cameraLookLabel(photo))}</span>
        <span>内容哈希</span><span>${photo.contentHash.slice(0, 16)}…</span>
        <span>导入时间</span><span>${formatDate(photo.importedAt)}</span>
        <span>RAW 解码</span><span>FlashRaw WASM 真实传感器解码；列表缩略图使用相机嵌入预览</span>
      </div>
    </section>
  `;
  void refreshPreviewImage();
}

function dimensionLabel(key: string): string {
  const labels: Record<string, string> = {
    composition: '构图',
    theme: '主题',
    color: '色彩',
    technical: '技术',
  };
  return labels[key] || key;
}

function renderLocalDetails(details: LocalScoreDetails): string {
  return `<div class="metrics">
      ${Object.entries(details.metrics)
        .map(([key, value]) => `<span>${metricLabel(key)}</span><span>${typeof value === 'number' ? formatNumber(value, 2) : escapeHtml(value)}</span>`)
        .join('')}
    </div>
    <ul class="checks">
      ${details.checks
        .map(
          (check) =>
            `<li><span class="${check.passed ? 'pass' : 'fail'}">${check.passed ? '✓' : '✗'}</span><span>${escapeHtml(check.message)}${check.deduction > 0 ? `（-${check.deduction}）` : ''}</span></li>`,
        )
        .join('')}
    </ul>
    <p class="hint">算法 ${escapeHtml(details.algorithmVersion)} · 分析图最长边 ${details.analysisMaxEdge}px · 阈值哈希 ${details.thresholdHash.slice(0, 8)}…</p>`;
}

function metricLabel(key: string): string {
  const labels: Record<string, string> = {
    laplacianVariance: 'Laplacian 方差',
    edgeDensity: '边缘密度',
    meanLuma: '平均亮度',
    contrast: '对比度',
    highlightClipRatio: '高光裁切',
    shadowClipRatio: '暗部裁切',
    colorCast: '色偏',
    entropy: '亮度熵',
    width: '分析宽',
    height: '分析高',
  };
  return labels[key] || key;
}

const schedulePreview = debounce(() => {
  void refreshPreviewImage();
}, 320);

function setPreviewLoading(loading: boolean): void {
  state.previewLoading = loading;
  const overlay = document.getElementById('previewLoading');
  const stage = document.getElementById('previewStage');
  overlay?.classList.toggle('hidden', !loading);
  stage?.classList.toggle('is-loading', loading);
}

function updatePreviewModeButtons(): void {
  document.querySelectorAll<HTMLElement>('[data-preview-mode]').forEach((button) => {
    button.classList.toggle('active', button.dataset.previewMode === state.previewMode);
  });
  const note = document.getElementById('previewNote');
  if (note && state.previewMode === 'base') note.textContent = '基础外观';
}

function pendingCropRect(): { x: number; y: number; width: number; height: number } | null {
  const detail = currentDetail();
  if (!detail) return null;
  const plan =
    (state.selectedCropPlanId
      ? detail.cropPlans.find((item) => item.id === state.selectedCropPlanId)
      : null) || detail.photo.appliedCrop;
  if (plan) {
    return { x: plan.x, y: plan.y, width: plan.width, height: plan.height };
  }
  const read = (id: string) => Number((document.getElementById(id) as HTMLInputElement | null)?.value);
  const x = read('cropX');
  const y = read('cropY');
  const width = read('cropW');
  const height = read('cropH');
  if (![x, y, width, height].every(Number.isFinite) || width <= 0.02 || height <= 0.02) return null;
  return { x, y, width, height };
}

async function setPreviewMode(mode: 'base' | 'adjusted' | 'crop'): Promise<void> {
  state.previewMode = mode;
  state.previewCropApplied = mode === 'crop';
  updatePreviewModeButtons();
  await refreshPreviewImage();
  if (mode === 'adjusted' && isGradingNeutral(state.gradingDraft) && !state.selectedPlanId) {
    toast('当前调色参数为中性：调色前后画面相同，拖动参数或生成方案后可见变化', 'info');
  }
}

async function refreshPreviewImage(): Promise<void> {
  const detail = currentDetail();
  if (!detail) return;
  const img = document.getElementById('previewImg') as HTMLImageElement | null;
  const note = document.getElementById('previewNote');
  if (!img) return;
  state.previewAbort?.abort();
  state.previewAbort = null;
  if (state.previewMode === 'base') {
    if (state.previewUrl) {
      URL.revokeObjectURL(state.previewUrl);
      state.previewUrl = null;
    }
    setPreviewLoading(true);
    img.onload = () => setPreviewLoading(false);
    img.onerror = () => setPreviewLoading(false);
    img.src = `/api/photos/${detail.photo.id}/base-preview?maxEdge=1600&v=${detail.photo.contentHash}`;
    if (note) note.textContent = `基础外观 · ${cameraLookLabel(detail.photo)}`;
    updateCropOverlay();
    return;
  }
  const controller = new AbortController();
  state.previewAbort = controller;
  setPreviewLoading(true);
  try {
    const body: Record<string, unknown> = { maxEdge: 1600 };
    if (state.selectedPlanId) body.planId = state.selectedPlanId;
    else body.params = state.gradingDraft;
    if (state.previewMode === 'crop') {
      if (state.selectedCropPlanId) body.cropPlanId = state.selectedCropPlanId;
      else {
        const rect = pendingCropRect();
        if (!rect) throw new Error('裁切范围无效，请检查 X/Y/宽/高');
        body.crop = rect;
      }
    }
    const blob = await fetchPreview(body, detail.photo.id, controller.signal);
    if (state.previewUrl) URL.revokeObjectURL(state.previewUrl);
    state.previewUrl = URL.createObjectURL(blob);
    img.src = state.previewUrl;
    await img.decode().catch(() => undefined);
    if (note) {
      note.textContent =
        state.previewMode === 'crop'
          ? `裁切 + 调色 · ${state.selectedCropPlanId ? '裁切方案' : '手动裁切输入'} · ${cameraLookLabel(detail.photo)}`
          : `调色预览 · ${cameraLookLabel(detail.photo)}`;
    }
  } catch (error) {
    if ((error as Error).name !== 'AbortError') {
      toast(error instanceof Error ? error.message : String(error), 'error');
    }
  } finally {
    if (state.previewAbort === controller) {
      state.previewAbort = null;
      setPreviewLoading(false);
    }
  }
  updateCropOverlay();
}

function updateCropOverlay(): void {
  const detail = currentDetail();
  const overlay = document.getElementById('cropOverlay');
  if (!detail || !overlay) return;
  const plan =
    (state.selectedCropPlanId ? detail.cropPlans.find((item) => item.id === state.selectedCropPlanId) : null) ||
    detail.photo.appliedCrop ||
    detail.cropPlans[0] ||
    null;
  if (!plan || state.previewMode === 'crop' || !state.showCropOverlay) {
    overlay.classList.add('hidden');
    return;
  }
  overlay.style.left = `${plan.x * 100}%`;
  overlay.style.top = `${plan.y * 100}%`;
  overlay.style.width = `${plan.width * 100}%`;
  overlay.style.height = `${plan.height * 100}%`;
  overlay.classList.remove('hidden');
}

/* Large viewer */

function viewerIndex(): number {
  return state.photos.findIndex((photo) => photo.id === state.viewerPhotoId);
}

function viewerModeFromPreview(): 'base' | 'adjusted' | 'crop' {
  if (state.previewMode === 'base') return 'base';
  if (state.previewMode === 'crop') return 'crop';
  return 'adjusted';
}

function setViewerZoom(zoom: 'fit' | 'actual'): void {
  state.viewerZoom = zoom;
  const stage = document.getElementById('viewerStage');
  stage?.classList.toggle('actual', zoom === 'actual');
  const button = $('viewerZoom') as HTMLButtonElement;
  button.textContent = zoom === 'fit' ? '100% 查看' : '适应窗口';
}

function setViewerMode(mode: 'base' | 'adjusted' | 'crop'): void {
  state.viewerMode = mode;
  document.querySelectorAll<HTMLElement>('[data-viewer-mode]').forEach((button) => {
    button.classList.toggle('active', button.dataset.viewerMode === mode);
  });
  void renderViewer();
}

async function openViewer(photoId?: string, mode?: 'base' | 'adjusted' | 'crop'): Promise<void> {
  const id = photoId || state.currentId;
  if (!id) return;
  if (state.currentId !== id) await openPhoto(id);
  state.viewerPhotoId = id;
  state.viewerMode = mode || viewerModeFromPreview();
  state.viewerOpen = true;
  setViewerZoom('fit');
  const dialog = $('viewerDialog') as HTMLDialogElement;
  if (!dialog.open) dialog.showModal();
  document.querySelectorAll<HTMLElement>('[data-viewer-mode]').forEach((button) => {
    button.classList.toggle('active', button.dataset.viewerMode === state.viewerMode);
  });
  await renderViewer();
}

async function renderViewer(): Promise<void> {
  const id = state.viewerPhotoId;
  const dialog = $('viewerDialog') as HTMLDialogElement;
  if (!id || !dialog.open) return;
  const photo = state.photos.find((item) => item.id === id) || state.detail?.photo;
  const img = document.getElementById('viewerImg') as HTMLImageElement | null;
  const note = document.getElementById('viewerNote');
  const loading = document.getElementById('viewerLoading');
  const title = document.getElementById('viewerTitle');
  const meta = document.getElementById('viewerMeta');
  if (!img || !photo) return;
  state.viewerAbort?.abort();
  state.viewerAbort = null;
  if (state.viewerUrl) {
    URL.revokeObjectURL(state.viewerUrl);
    state.viewerUrl = null;
  }
  if (title) title.textContent = photo.filename;
  if (meta) {
    meta.textContent = `${photo.width || '?'} × ${photo.height || '?'} · ${fileSize(photo.fileSize)} · ${cameraLookLabel(photo)}`;
  }
  loading?.classList.remove('hidden');
  const prev = $('viewerPrev') as HTMLButtonElement;
  const next = $('viewerNext') as HTMLButtonElement;
  const index = viewerIndex();
  prev.disabled = index <= 0;
  next.disabled = index < 0 || index >= state.photos.length - 1;
  if (state.viewerMode === 'base') {
    if (state.viewerUrl) {
      URL.revokeObjectURL(state.viewerUrl);
      state.viewerUrl = null;
    }
    img.onload = () => loading?.classList.add('hidden');
    img.onerror = () => loading?.classList.add('hidden');
    img.src = `/api/photos/${encodeURIComponent(id)}/base-preview?maxEdge=2400&v=${photo.contentHash}`;
    if (note) note.textContent = `基础外观 · ${cameraLookLabel(photo)}`;
    return;
  }
  const requestedMode = state.viewerMode;
  const controller = new AbortController();
  state.viewerAbort = controller;
  try {
    const body: Record<string, unknown> = { maxEdge: 2400 };
    if (state.selectedPlanId) body.planId = state.selectedPlanId;
    else body.params = state.gradingDraft;
    if (requestedMode === 'crop') {
      if (state.selectedCropPlanId) body.cropPlanId = state.selectedCropPlanId;
      else {
        const rect = pendingCropRect();
        if (!rect) throw new Error('裁切范围无效，请检查 X/Y/宽/高');
        body.crop = rect;
      }
    }
    const blob = await fetchPreview(body, id, controller.signal);
    if (state.viewerMode !== requestedMode) return;
    if (state.viewerUrl) URL.revokeObjectURL(state.viewerUrl);
    state.viewerUrl = URL.createObjectURL(blob);
    img.src = state.viewerUrl;
    await img.decode().catch(() => undefined);
    if (note) {
      note.textContent =
        requestedMode === 'crop'
          ? `裁切 + 调色 · ${cameraLookLabel(photo)}`
          : `调色后 · ${cameraLookLabel(photo)}`;
    }
  } catch (error) {
    if ((error as Error).name !== 'AbortError') {
      toast(error instanceof Error ? error.message : String(error), 'error');
    }
  } finally {
    if (state.viewerAbort === controller) state.viewerAbort = null;
    loading?.classList.add('hidden');
  }
}

async function stepViewer(delta: number): Promise<void> {
  const index = viewerIndex();
  const target = state.photos[index + delta];
  if (!target) return;
  await openPhoto(target.id, { keepPreview: true });
  if (state.detail) syncDraftFromDetail(state.detail);
  state.viewerPhotoId = target.id;
  await renderViewer();
}

function closeViewer(): void {
  state.viewerAbort?.abort();
  state.viewerAbort = null;
  state.viewerOpen = false;
  if (state.viewerUrl) {
    URL.revokeObjectURL(state.viewerUrl);
    state.viewerUrl = null;
  }
  const dialog = $('viewerDialog') as HTMLDialogElement;
  if (dialog.open) dialog.close();
}

function syncDraftFromDetail(detail: PhotoDetail): void {
  state.gradingDraft = cloneParams(detail.photo.appliedPlan?.params || NEUTRAL_GRADING_PARAMS);
  state.selectedPlanId = detail.photo.appliedPlan?.id || null;
  state.selectedCropPlanId =
    detail.photo.appliedCrop?.id || detail.cropPlans[0]?.id || null;
}

async function openPhoto(id: string, options: { keepPreview?: boolean } = {}): Promise<void> {
  state.currentId = id;
  const detail = await api<PhotoDetail>(`/api/photos/${id}`);
  state.detail = detail;
  if (!options.keepPreview) {
    state.previewMode = 'base';
    state.previewCropApplied = false;
    syncDraftFromDetail(detail);
  } else {
    if (!state.selectedPlanId) state.selectedPlanId = detail.photo.appliedPlan?.id || null;
    if (!state.selectedCropPlanId) state.selectedCropPlanId = detail.photo.appliedCrop?.id || detail.cropPlans[0]?.id || null;
  }
  renderInspector();
  renderGrid();
}

async function refreshDetail(options: { keepPreview?: boolean } = {}): Promise<void> {
  if (!state.currentId) return;
  await openPhoto(state.currentId, options);
}

async function refreshAfterMutation(): Promise<void> {
  await Promise.all([loadPhotos(), refreshDetail({ keepPreview: true }), loadStatus()]);
}

function resetFilters(): void {
  state.photos = [];
  state.total = 0;
}

/* Actions */

async function localScore(photoId: string | null, force = false): Promise<void> {
  if (!photoId) throw new Error('没有选中照片');
  const { job } = await apiPost<{ job: Job }>('/api/jobs/local-score', {
    photoIds: [photoId],
    force,
  });
  trackJob(job, '本地评分');
}

async function aiSingle(photoId: string | null, label: string, fn: () => Promise<void>): Promise<void> {
  if (!photoId) throw new Error('没有选中照片');
  if (state.aiBusy) {
    toast('已有 AI 请求进行中，请稍候', 'info');
    return;
  }
  state.aiBusy = true;
  toast(`${label}…`, 'info');
  try {
    await fn();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    toast(message, 'error');
    if (/API Key|Key|豆包|OpenCode|路径/.test(message)) {
      openSettings();
    }
  } finally {
    state.aiBusy = false;
  }
}

async function addTag(): Promise<void> {
  const detail = currentDetail();
  const input = document.getElementById('newTagInput') as HTMLInputElement | null;
  if (!detail || !input || !input.value.trim()) return;
  await apiPost(`/api/photos/${detail.photo.id}/tags`, { name: input.value.trim() });
  input.value = '';
  await refreshAfterMutation();
}

async function editTag(tagId: number, currentName: string): Promise<void> {
  const name = window.prompt('修改标签（会标记为人工标签）', currentName);
  if (name === null) return;
  if (!name.trim()) return;
  await apiPatch(`/api/tags/${tagId}`, { name: name.trim() });
  await refreshAfterMutation();
}

async function deleteTag(tagId: number, name: string): Promise<void> {
  const ok = await confirmAction({
    title: '删除标签',
    html: `<p>确定删除标签“${escapeHtml(name)}”吗？</p>`,
    okText: '删除',
  });
  if (!ok) return;
  await apiDelete(`/api/tags/${tagId}`);
  await refreshAfterMutation();
}

async function saveManualScore(): Promise<void> {
  const detail = currentDetail();
  if (!detail) return;
  const scoreInput = document.getElementById('manualScoreInput') as HTMLInputElement | null;
  const noteInput = document.getElementById('manualNoteInput') as HTMLInputElement | null;
  const score = Number(scoreInput?.value);
  if (!Number.isInteger(score) || score < 1 || score > 10) {
    toast('人工评分必须是 1～10 的整数', 'error');
    return;
  }
  await apiPost(`/api/photos/${detail.photo.id}/manual-score`, {
    score,
    note: noteInput?.value.trim() || null,
  });
  toast('人工评分已保存（优先显示）', 'ok');
  await refreshAfterMutation();
}

async function saveManualPlan(apply: boolean): Promise<void> {
  const detail = currentDetail();
  if (!detail) return;
  const { plan } = await apiPost<{ plan: GradingPlan }>(`/api/photos/${detail.photo.id}/grading/plans`, {
    params: state.gradingDraft,
    name: isGradingNeutral(state.gradingDraft) ? '中性参数' : '手动调色',
  });
  if (apply) {
    await apiPost(`/api/photos/${detail.photo.id}/grading/apply`, { planId: plan.id });
    toast(isGradingNeutral(plan.params) ? '已恢复中性（未调色）' : '调色方案已应用', 'ok');
  } else {
    toast('已保存手动调色方案', 'ok');
  }
  state.selectedPlanId = plan.id;
  await refreshAfterMutation();
}

async function applyPlan(planId: string): Promise<void> {
  const detail = currentDetail();
  if (!detail) return;
  const { plan } = await apiPost<{ plan: GradingPlan }>(`/api/photos/${detail.photo.id}/grading/apply`, { planId });
  toast('调色方案已应用', 'ok');
  state.selectedPlanId = planId;
  state.gradingDraft = cloneParams(plan.params);
  state.previewMode = 'adjusted';
  await refreshAfterMutation();
}

async function applyCrop(planId: string): Promise<void> {
  const detail = currentDetail();
  if (!detail) return;
  await apiPost(`/api/photos/${detail.photo.id}/crop/apply`, { planId });
  toast('裁切方案已应用', 'ok');
  state.selectedCropPlanId = planId;
  state.previewCropApplied = true;
  state.previewMode = 'crop';
  await refreshAfterMutation();
}

async function saveManualCrop(): Promise<void> {
  const detail = currentDetail();
  if (!detail) return;
  const read = (id: string) => Number((document.getElementById(id) as HTMLInputElement | null)?.value);
  const body = {
    x: read('cropX'),
    y: read('cropY'),
    width: read('cropW'),
    height: read('cropH'),
    aspect: (document.getElementById('cropAspect') as HTMLInputElement | null)?.value || '自定义',
    reason: (document.getElementById('cropReason') as HTMLInputElement | null)?.value || '手动裁切',
  };
  const { plan } = await apiPost<{ plan: CropPlan }>(`/api/photos/${detail.photo.id}/crop/plans`, body);
  toast('手动裁切方案已保存，可点击“裁切 + 调色”预览', 'ok');
  state.selectedCropPlanId = plan.id;
  state.previewMode = 'crop';
  await refreshAfterMutation();
}

async function installLightroom(planId: string): Promise<void> {
  const detail = currentDetail();
  if (!detail) return;
  try {
    const result = await apiPost<{ path: string; note: string; verified: boolean }>(
      `/api/photos/${detail.photo.id}/grading/lightroom`,
      { planId },
    );
    const status = document.getElementById('lrStatus');
    if (status) status.textContent = `预设文件已写入并回读校验：${result.path}。${result.note}`;
    toast('XMP 已写入预设目录并回读校验；请重启 Lightroom 或刷新预设面板', 'ok');
  } catch (error) {
    if (error instanceof ApiError && error.status === 409) {
      toast('请先在设置中选择 Lightroom 版本和预设目录', 'error');
      openSettings();
      return;
    }
    throw error;
  }
}

async function generateAiScore(photoId: string | null): Promise<void> {
  await aiSingle(photoId, 'AI 评分中', async () => {
    if (!photoId) return;
    await apiPost<AiScore>(`/api/photos/${photoId}/ai-score`, {});
    await refreshAfterMutation();
    toast('AI 评分完成', 'ok');
  });
}

async function generateAiTags(photoId: string | null): Promise<void> {
  await aiSingle(photoId, 'AI 生成标签中', async () => {
    if (!photoId) return;
    const result = await apiPost<{ added: number; skipped: number }>(`/api/photos/${photoId}/ai-tags`, {});
    await refreshAfterMutation();
    toast(`AI 标签：新增 ${result.added}，已存在/冲突 ${result.skipped}`, 'ok');
  });
}

async function generateAiGrading(photoId: string | null): Promise<void> {
  await aiSingle(photoId, 'AI 生成调色方案中', async () => {
    if (!photoId) return;
    const { plan } = await apiPost<{ plan: GradingPlan }>(`/api/photos/${photoId}/ai-grading`, {});
    state.selectedPlanId = plan.id;
    state.gradingDraft = cloneParams(plan.params);
    state.previewMode = 'adjusted';
    await refreshAfterMutation();
    toast('AI 调色方案已生成，尚未应用', 'ok');
  });
}

async function generateAiCrop(photoId: string | null): Promise<void> {
  await aiSingle(photoId, 'AI 分析裁切中', async () => {
    if (!photoId) return;
    const { plan } = await apiPost<{ plan: CropPlan }>(`/api/photos/${photoId}/ai-crop`, {});
    state.selectedCropPlanId = plan.id;
    state.previewCropApplied = false;
    state.previewMode = 'base';
    await refreshAfterMutation();
    toast('AI 裁切建议已生成，尚未应用', 'ok');
  });
}

async function generateAiStyle(photoId: string | null): Promise<void> {
  await aiSingle(photoId, 'AI 推荐摄影师风格中', async () => {
    if (!photoId) return;
    await apiPost(`/api/photos/${photoId}/style-recommend`, {});
    await refreshAfterMutation();
    toast('风格推荐已生成', 'ok');
  });
}

async function previewStyle(resultId: string, index: number): Promise<void> {
  const detail = currentDetail();
  if (!detail) return;
  const result = detail.styleRecommendations.find((item) => item.id === resultId);
  const recommendation = result?.recommendations[index];
  if (!recommendation) return;
  state.gradingDraft = cloneParams(recommendation.params);
  state.selectedPlanId = null;
  state.previewMode = 'adjusted';
  renderInspector();
  toast('已载入推荐参数，尚未保存', 'info');
}

async function applyStyle(resultId: string, index: number): Promise<void> {
  const detail = currentDetail();
  if (!detail) return;
  const { plan } = await apiPost<{ plan: GradingPlan }>(`/api/style-recommendations/${resultId}/apply`, {
    index,
    apply: true,
  });
  state.selectedPlanId = plan.id;
  state.gradingDraft = cloneParams(plan.params);
  state.previewMode = 'adjusted';
  toast('风格方案已保存并应用', 'ok');
  await refreshAfterMutation();
}

/* Batch actions */

async function selectAllFiltered(): Promise<void> {
  const params = new URLSearchParams();
  params.set('view', state.view);
  if (state.search.trim()) params.set('search', state.search.trim());
  params.set('scoreKind', state.scoreKind);
  if (state.minScore) params.set('minScore', state.minScore);
  if (state.albumId) params.set('albumId', state.albumId);
  params.set('sort', state.sort);
  params.set('limit', '2000');
  params.set('offset', '0');
  const result = await api<PhotoListResult>(`/api/photos?${params.toString()}`);
  state.selected = new Set(result.items.map((photo) => photo.id));
  renderGrid();
  if (result.total > result.items.length) {
    toast(`当前筛选共 ${result.total} 张，本次已选择前 ${result.items.length} 张`, 'info');
  } else {
    toast(`已选择当前筛选结果 ${result.items.length} 张`, 'ok');
  }
}

async function batchLocal(): Promise<void> {
  if (state.jobTimer !== null) {
    toast('已有批处理任务进行中，请等待完成或取消', 'info');
    return;
  }
  const ids = targetIds();
  if (!ids.length) {
    toast('请选择照片', 'error');
    return;
  }
  const { job } = await apiPost<{ job: Job }>('/api/jobs/local-score', { photoIds: ids });
  trackJob(job, '批量本地评分');
}

async function batchAi(task: 'score' | 'tags'): Promise<void> {
  if (state.jobTimer !== null) {
    toast('已有批处理任务进行中，请等待完成或取消', 'info');
    return;
  }
  const ids = targetIds();
  if (!ids.length) {
    toast('请选择照片', 'error');
    return;
  }
  const preflight = await api<Preflight>(`/api/ai/preflight?count=${ids.length}`);
  const ready = preflight.ready ?? preflight.apiKeyConfigured;
  if (!ready) {
    toast(preflight.detail || '当前 AI Provider 未就绪', 'error');
    openSettings();
    return;
  }
  if (ids.length > 1) {
    const ok = await confirmAction({
      title: task === 'score' ? '确认批量 AI 评分' : '确认批量 AI 标签',
      html: `
        <p>照片数量：<b>${ids.length}</b></p>
        <p>Provider：<b>${PROVIDER_LABELS[preflight.provider]}</b>（${preflight.kind === 'desktop' ? '本机桌面版 CDP' : 'HTTP API'}）</p>
        <p>模型：<b>${escapeHtml(preflight.model)}</b></p>
        <p>并发：${preflight.concurrency}</p>
        <p class="hint">${escapeHtml(preflight.note)}</p>`,
      okText: '开始发送',
    });
    if (!ok) return;
  }
  const path = task === 'score' ? '/api/jobs/ai-score' : '/api/jobs/ai-tags';
  const { job } = await apiPost<{ job: Job }>(path, {
    photoIds: ids,
    confirm: ids.length > 1,
  });
  trackJob(job, task === 'score' ? '批量 AI 评分' : '批量 AI 标签');
}

/* Preview actions */

async function runAction(action: string, target: HTMLElement): Promise<void> {
  const detail = currentDetail();
  const photoId = detail?.photo.id || null;
  const id = target.dataset.id || '';
  const index = Number(target.dataset.index || 0);
  switch (action) {
    case 'local-score':
      return localScore(photoId);
    case 'ai-score':
      return generateAiScore(photoId);
    case 'ai-tags':
      return generateAiTags(photoId);
    case 'manual-save':
      return saveManualScore();
    case 'manual-clear':
      if (!photoId) return;
      await apiDelete(`/api/photos/${photoId}/manual-score`);
      toast('已清除人工评分', 'ok');
      return refreshAfterMutation();
    case 'tag-add':
      return addTag();
    case 'tag-edit': {
      const tag = detail?.photo.tags.find((item) => item.id === Number(id));
      if (tag) return editTag(tag.id, tag.name);
      return;
    }
    case 'tag-delete': {
      const tag = detail?.photo.tags.find((item) => item.id === Number(id));
      if (tag) return deleteTag(tag.id, tag.name);
      return;
    }
    case 'grading-ai':
      return generateAiGrading(photoId);
    case 'grading-save':
      return saveManualPlan(false);
    case 'grading-apply-current':
      return saveManualPlan(true);
    case 'grading-undo':
      if (!photoId) return;
      await apiDelete(`/api/photos/${photoId}/grading/apply`);
      toast('已撤销调色，回到未调色', 'ok');
      state.previewMode = 'base';
      state.previewCropApplied = false;
      return refreshAfterMutation();
    case 'plan-preview': {
      const plan = detail?.plans.find((item) => item.id === id);
      if (!plan) return;
      state.gradingDraft = cloneParams(plan.params);
      state.selectedPlanId = plan.id;
      state.previewMode = 'adjusted';
      renderInspector();
      return;
    }
    case 'plan-apply':
      return applyPlan(id);
    case 'plan-export': {
      const plan = detail?.plans.find((item) => item.id === id);
      if (!plan || !photoId) return;
      await apiPost(`/api/photos/${photoId}/grading/apply`, { planId: plan.id });
      state.selected = new Set([photoId]);
      renderGrid();
      openExport('grading');
      return;
    }
    case 'plan-xmp':
      if (!photoId) return;
      downloadUrl(`/api/photos/${photoId}/grading/xmp?planId=${encodeURIComponent(id)}`);
      return;
    case 'plan-lr':
      return installLightroom(id);
    case 'crop-ai':
      return generateAiCrop(photoId);
    case 'crop-preview': {
      const plan = detail?.cropPlans.find((item) => item.id === id);
      if (!plan) return;
      state.selectedCropPlanId = plan.id;
      state.previewCropApplied = true;
      state.previewMode = 'crop';
      updatePreviewModeButtons();
      return refreshPreviewImage();
    }
    case 'crop-apply':
      return applyCrop(id);
    case 'crop-export': {
      const plan = detail?.cropPlans.find((item) => item.id === id);
      if (!plan || !photoId) return;
      await apiPost(`/api/photos/${photoId}/crop/apply`, { planId: plan.id });
      state.selected = new Set([photoId]);
      renderGrid();
      openExport('crop');
      return;
    }
    case 'crop-save':
      return saveManualCrop();
    case 'crop-undo':
      if (!photoId) return;
      await apiDelete(`/api/photos/${photoId}/crop/apply`);
      toast('已撤销裁切', 'ok');
      state.previewCropApplied = false;
      state.previewMode = 'base';
      state.selectedCropPlanId = detail?.cropPlans[0]?.id || null;
      return refreshAfterMutation();
    case 'style-ai':
      return generateAiStyle(photoId);
    case 'style-preview':
      return previewStyle(target.dataset.result || '', index);
    case 'style-apply':
      return applyStyle(target.dataset.result || '', index);
    case 'preview-viewer':
      return openViewer(photoId || undefined, viewerModeFromPreview());
    case 'preview-base':
      return setPreviewMode('base');
    case 'preview-adjusted':
      return setPreviewMode('adjusted');
    case 'preview-crop':
      return setPreviewMode('crop');
    case 'toggle-overlay':
      state.showCropOverlay = !state.showCropOverlay;
      renderInspector();
      return;
    case 'caption-copy':
    case 'caption-save':
    case 'caption-regenerate':
      return handleCaptionAction(action, target);
    default:
      return;
  }
}

/* Job tracking */

const JOB_TITLES: Record<string, string> = {
  'local-score': '本地评分',
  'ai-score': 'AI 评分',
  'ai-tags': 'AI 标签',
  export: '导出',
};

function stopJobPolling(): void {
  if (state.jobTimer !== null) {
    clearInterval(state.jobTimer);
    state.jobTimer = null;
  }
}

function trackJob(job: Job, title: string): void {
  state.activeJobId = job.id;
  state.activeJob = job;
  $('#jobTitle').textContent = title;
  $('#jobPanel').classList.remove('hidden');
  renderJob(job);
  stopJobPolling();
  state.jobTimer = window.setInterval(async () => {
    try {
      const current = await api<Job>(`/api/jobs/${job.id}`);
      state.activeJob = current;
      renderJob(current);
      if (['completed', 'failed', 'cancelled'].includes(current.status)) {
        stopJobPolling();
        await onJobFinished(current);
      }
    } catch (error) {
      stopJobPolling();
      toast(error instanceof Error ? error.message : String(error), 'error');
    }
  }, 700);
}

function renderJob(job: Job): void {
  const percent = job.total > 0 ? (job.completed / job.total) * 100 : 0;
  $('#jobProgressBar').style.width = `${percent}%`;
  $('#jobStats').textContent = `${job.status === 'running' ? '进行中' : jobStatusLabel(job.status)} · 完成 ${job.completed}/${job.total} · 成功 ${job.succeeded} · 失败/未就绪 ${job.failed}${jobUsageSummary(job)}`;
  const failed = job.items.filter((item) => ['failed', 'not_ready', 'skipped', 'cancelled'].includes(item.status));
  $('#jobErrors').innerHTML = failed
    .slice(0, 12)
    .map((item) => `<div>${escapeHtml(item.photoId ? photoName(item.photoId) : '本组')}：${escapeHtml(item.error || item.status)}</div>`)
    .join('');
  const exportId = typeof job.options.exportId === 'string' ? job.options.exportId : null;
  $('#jobViewExport').classList.toggle('hidden', !exportId);
  $('#jobCancel').classList.toggle('hidden', !['running', 'queued'].includes(job.status));
  if (exportId) state.lastExportId = exportId;
}

function jobUsageSummary(job: Job): string {
  if (job.type !== 'ai-score' && job.type !== 'ai-tags') return '';
  let prompt = 0;
  let completion = 0;
  let total = 0;
  let unknown = 0;
  let cached = 0;
  for (const item of job.items) {
    const result = item.result;
    if (!result || typeof result !== 'object' || !('usage' in result)) continue;
    if ('cached' in result && result.cached === true) {
      cached += 1;
      continue;
    }
    const usage = (result as { usage: TokenUsage | null }).usage;
    if (!usage) continue;
    if (usage.source === 'unknown') {
      unknown += 1;
      continue;
    }
    prompt += usage.promptTokens ?? 0;
    completion += usage.completionTokens ?? 0;
    total += usage.totalTokens ?? 0;
  }
  const cacheNote = cached ? ` · 缓存 ${cached} 张未计费` : '';
  if (prompt + completion === 0) {
    if (unknown > 0) return ` · Token 用量：${unknown} 张未知${cacheNote}`;
    return cached ? ` · 全部命中缓存，未产生新 Token 用量` : '';
  }
  return ` · Token 实际合计 ${total}（输入 ${prompt} / 输出 ${completion}）${unknown ? ` · ${unknown} 张未知` : ''}${cacheNote}`;
}

function jobStatusLabel(status: string): string {
  return status === 'completed' ? '已完成' : status === 'failed' ? '失败' : status === 'cancelled' ? '已取消' : '排队中';
}

async function onJobFinished(job: Job): Promise<void> {
  if (job.status === 'cancelled') {
    toast('任务已取消；已发出的付费 AI 请求无法撤回', 'info');
  } else if (job.failed > 0) {
    toast(`任务结束：成功 ${job.succeeded}，失败/未就绪 ${job.failed}。逐张原因见任务面板。`, 'error');
  } else {
    toast('任务完成', 'ok');
  }
  await Promise.all([loadPhotos(), loadStatus()]);
  if (state.currentId) await refreshDetail({ keepPreview: true });
  const exportId = typeof job.options.exportId === 'string' ? job.options.exportId : null;
  if (exportId) {
    await loadExportBatch(exportId);
    if (job.status !== 'cancelled') {
      const dialog = $('exportDialog') as HTMLDialogElement;
      if (!dialog.open) dialog.showModal();
      toast('导出完成，结果与文案已显示', 'ok');
    }
  }
}

/* Export */

function openExport(kind?: 'grading' | 'crop' | 'combined'): void {
  const ids = targetIds();
  if (!ids.length) {
    toast('请选择照片', 'error');
    return;
  }
  state.exportTargets = ids;
  const s = settings();
  const dir = s.export.defaultDir || '';
  $input('exportDir').value = dir;
  $select('exportFormat').value = s.export.format;
  $input('exportQuality').value = String(s.export.quality);
  if (kind) $select('exportKind').value = kind;
  $('#exportSelectionInfo').textContent = `将导出 ${ids.length} 张。缺少对应已应用方案的照片会标记为“未就绪”，不会被静默按原图导出。`;
  $('#exportResult').innerHTML = '';
  const dialog = $('exportDialog') as HTMLDialogElement;
  if (!dialog.open) dialog.showModal();
}

async function startExport(): Promise<void> {
  if (state.jobTimer !== null) {
    toast('已有批处理任务进行中，请等待完成或取消', 'info');
    return;
  }
  const button = $('startExport') as HTMLButtonElement;
  const outputDir = $input('exportDir').value.trim();
  if (!outputDir) {
    toast('请选择导出目录', 'error');
    return;
  }
  button.disabled = true;
  try {
    const result = await apiPost<{ exportId: string; job: Job }>('/api/exports', {
      photoIds: state.exportTargets,
      kind: $select('exportKind').value,
      outputDir,
      format: $select('exportFormat').value,
      quality: Number($input('exportQuality').value),
    });
    state.lastExportId = result.exportId;
    $('#exportResult').innerHTML = '<p class="hint">导出已开始，进度见右下角任务面板。</p>';
    trackJob(result.job, '导出');
  } catch (error) {
    toast(error instanceof Error ? error.message : String(error), 'error');
  } finally {
    button.disabled = false;
  }
}

function stopExportPolling(): void {
  if (state.exportBatchTimer !== null) {
    clearInterval(state.exportBatchTimer);
    state.exportBatchTimer = null;
  }
}

async function loadExportBatch(exportId: string, attempts = 0): Promise<void> {
  const batch = await api<ExportBatch & { items: ExportItem[] }>(`/api/exports/${exportId}`);
  state.lastExportId = exportId;
  renderExportResult(batch);
  const waitingForCaption =
    batch.succeeded > 0 &&
    batch.status !== 'cancelled' &&
    (batch.caption === null || batch.caption.status === 'pending');
  if (waitingForCaption && attempts < 80) {
    stopExportPolling();
    state.exportBatchTimer = window.setTimeout(() => {
      void loadExportBatch(exportId, attempts + 1);
    }, 1250);
  }
}

function statusLabel(status: string): string {
  const labels: Record<string, string> = {
    success: '成功',
    failed: '失败',
    not_ready: '未就绪',
    skipped: '已跳过',
    pending: '等待',
  };
  return labels[status] || status;
}

function renderExportResult(batch: ExportBatch & { items: ExportItem[] }): void {
  const container = $('#exportResult');
  const caption = batch.caption;
  const items = batch.items
    .map((item) => {
      const name = photoName(item.photoId);
      return `<div class="export-item">
        <div><b>${escapeHtml(name)}</b> <span class="pill ${item.status === 'success' ? 'applied' : ''}">${statusLabel(item.status)}</span></div>
        <div></div>
        ${item.outputPath ? `<div class="path">${escapeHtml(item.outputPath)}</div>` : ''}
        ${item.error ? `<div class="error">${escapeHtml(item.error)}</div>` : ''}
      </div>`;
    })
    .join('');
  let captionHtml = '';
  if (caption) {
    if (caption.status === 'ready' && caption.text) {
      captionHtml = `<div class="caption-box">
        <h4>朋友圈文案 <span class="pill applied">${caption.edited ? '已人工编辑' : 'AI 生成'}</span></h4>
        <div class="caption-text">${escapeHtml(caption.text)}</div>
        <textarea id="captionEdit">${escapeHtml(caption.text)}</textarea>
        <div class="usage">${escapeHtml(caption.provider || '')} / ${escapeHtml(caption.model || '')} · ${formatUsage(caption.usage)}</div>
        <div class="button-row">
          <button data-act="caption-copy">复制</button>
          <button data-act="caption-save">保存编辑</button>
          <button data-act="caption-regenerate">重新生成</button>
        </div>
      </div>`;
    } else if (caption.status === 'pending') {
      captionHtml = `<div class="caption-box"><h4>朋友圈文案</h4><p class="hint">正在生成本组文案…</p><button data-act="caption-regenerate">重试生成</button></div>`;
    } else {
      captionHtml = `<div class="caption-box"><h4>朋友圈文案</h4><p class="error">${escapeHtml(caption.error || '生成失败')}</p><p class="hint">导出文件不受影响。</p><button data-act="caption-regenerate">重新生成</button></div>`;
    }
  } else if (batch.status !== 'running') {
    captionHtml = '<div class="caption-box"><p class="hint">本批次没有生成文案（可能没有成功导出的照片）。</p></div>';
  }
  container.innerHTML = `
    <div class="plan-head"><h3>导出结果</h3><span class="plan-meta">${escapeHtml(batch.kind)} · ${batch.succeeded} 成功 / ${batch.failed} 失败 · ${formatDate(batch.finishedAt || batch.createdAt)}</span></div>
    ${items || '<p class="hint">暂无导出项</p>'}
    ${captionHtml}
  `;
}

async function handleCaptionAction(action: string, target: HTMLElement): Promise<void> {
  const exportId = state.lastExportId;
  if (!exportId) return;
  const textarea = document.getElementById('captionEdit') as HTMLTextAreaElement | null;
  if (action === 'caption-copy') {
    const text = textarea?.value || '';
    if (text && (await copyText(text))) toast('文案已复制', 'ok');
    return;
  }
  if (action === 'caption-save') {
    if (!textarea) return;
    await apiPatch(`/api/exports/${exportId}/caption`, { text: textarea.value });
    toast('文案已保存', 'ok');
    await loadExportBatch(exportId);
    return;
  }
  if (action === 'caption-regenerate') {
    const button = target as HTMLButtonElement;
    button.disabled = true;
    try {
      await apiPost(`/api/exports/${exportId}/caption/regenerate`, {});
      toast('文案已重新生成', 'ok');
      await loadExportBatch(exportId);
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), 'error');
      await loadExportBatch(exportId);
    } finally {
      button.disabled = false;
    }
  }
}

async function refreshOpenCodeModels(): Promise<void> {
  const result = await api<{ models: string[]; current: string }>('/api/ai/models?provider=opencode');
  const list = document.getElementById('opencode-models') as HTMLDataListElement | null;
  if (list) {
    list.innerHTML = result.models
      .map((id) => `<option value="${escapeHtml(id)}"></option>`)
      .join('');
  }
  const input = document.getElementById('provider-opencode-model') as HTMLInputElement | null;
  if (input && !input.value.trim() && result.models[0]) input.value = result.models[0];
  toast(`已获取 OpenCode Go 模型 ${result.models.length} 个`, 'ok');
}

async function detectDoubao(): Promise<void> {
  const result = await api<{ exePath: string | null }>('/api/system/detect-doubao');
  const input = document.getElementById('provider-doubao-exePath') as HTMLInputElement | null;
  if (!result.exePath) {
    toast('没有在常见位置或开始菜单找到豆包桌面版，请手动填写路径', 'error');
    return;
  }
  if (input) input.value = result.exePath;
  toast(`已找到豆包桌面版：${result.exePath}`, 'ok');
}

/* Settings */

function openSettings(): void {
  if (!state.settings) {
    void loadSettings().then(() => openSettings()).catch((error) => toast(String(error), 'error'));
    return;
  }
  renderSettingsForm();
  const dialog = $('settingsDialog') as HTMLDialogElement;
  if (!dialog.open) dialog.showModal();
}

function numberField(id: string): number {
  return Number((document.getElementById(id) as HTMLInputElement | null)?.value || 0);
}

async function saveSettings(): Promise<void> {
  const providers = {
    doubao: {
      exePath: (document.getElementById('provider-doubao-exePath') as HTMLInputElement).value.trim(),
      cdpPort: numberField('provider-doubao-cdpPort'),
      timeoutMs: numberField('provider-doubao-timeout'),
      concurrency: 1,
      autoRestart: (document.getElementById('provider-doubao-autoRestart') as HTMLInputElement | null)?.checked !== false,
    },
    opencode: {
      baseUrl: (document.getElementById('provider-opencode-baseUrl') as HTMLInputElement).value.trim(),
      model: (document.getElementById('provider-opencode-model') as HTMLInputElement).value.trim(),
      timeoutMs: numberField('provider-opencode-timeout'),
      concurrency: numberField('provider-opencode-concurrency'),
      sessionId: (document.getElementById('provider-opencode-session') as HTMLInputElement).value.trim(),
    },
  };
  const apiKeys: Record<string, string> = {};
  const clearApiKeys: ProviderId[] = [];
  const keyInput = document.getElementById('provider-opencode-key') as HTMLInputElement | null;
  if (keyInput?.value.trim()) apiKeys.opencode = keyInput.value.trim();
  const clear = document.getElementById('provider-opencode-clear') as HTMLInputElement | null;
  if (clear?.checked) clearApiKeys.push('opencode');
  const thresholds: Record<string, number> = {};
  for (const def of THRESHOLD_DEFS) thresholds[def.key] = numberField(`th-${def.key}`);
  const patch = {
    localScore: thresholds,
    ai: {
      activeProvider: $select('activeProvider').value,
      maxRetries: numberField('maxRetries'),
      providers,
    },
    export: {
      format: $select('defaultFormat').value,
      quality: numberField('defaultQuality'),
      defaultDir: $input('defaultExportDir').value.trim(),
    },
    tasks: {
      imageConcurrency: numberField('imageConcurrency'),
      aiConcurrency: numberField('aiConcurrency'),
    },
    lightroom: {
      version: $input('lightroomVersion').value.trim(),
      presetDir: $input('lightroomDir').value.trim(),
    },
    apiKeys: Object.keys(apiKeys).length ? apiKeys : undefined,
    clearApiKeys: clearApiKeys.length ? clearApiKeys : undefined,
  };
  try {
    await apiPut<PublicSettings>('/api/settings', patch);
    await loadSettings();
    await Promise.all([loadStatus(), loadPhotos()]);
    if (state.currentId) await refreshDetail({ keepPreview: true });
    toast('设置已保存', 'ok');
    ($('settingsDialog') as HTMLDialogElement).close();
  } catch (error) {
    toast(error instanceof Error ? error.message : String(error), 'error');
  }
}

async function chooseDirectory(purpose: 'import' | 'export' | 'lightroom'): Promise<string | null> {
  try {
    const { directory } = await api<{ directory: string | null }>(
      `/api/system/pick-directory?purpose=${purpose}`,
    );
    return directory;
  } catch (error) {
    toast(error instanceof Error ? error.message : String(error), 'error');
    return null;
  }
}

async function importFolder(): Promise<void> {
  const directory = await chooseDirectory('import');
  if (!directory) return;
  const button = $('importBtn') as HTMLButtonElement;
  button.disabled = true;
  const original = button.textContent;
  button.textContent = '导入中…';
  try {
    const report = await apiPost<ImportReport>('/api/photos/import', { directory });
    const failed = report.failed.length;
    toast(
      `扫描 ${report.scanned}，新增 ${report.imported}，更新 ${report.updated}，不支持 ${report.skippedUnsupported.length}，失败 ${failed}`,
      failed ? 'error' : 'ok',
    );
    await Promise.all([loadPhotos(), loadStatus()]);
  } catch (error) {
    toast(error instanceof Error ? error.message : String(error), 'error');
  } finally {
    button.disabled = false;
    button.textContent = original;
  }
}

/* Confirm dialog */

let confirmResolver: ((value: boolean) => void) | null = null;

function confirmAction(options: { title: string; html: string; okText?: string }): Promise<boolean> {
  const dialog = $('confirmDialog') as HTMLDialogElement;
  $('#confirmTitle').textContent = options.title;
  $('#confirmBody').innerHTML = options.html;
  $('#confirmOk').textContent = options.okText || '确认';
  $('#confirmBody').scrollTop = 0;
  dialog.showModal();
  return new Promise((resolve) => {
    confirmResolver = resolve;
  });
}

/* Events */

function bindEvents(): void {
  $('#views').addEventListener('click', (event) => {
    const button = (event.target as HTMLElement).closest('[data-view]') as HTMLElement | null;
    if (!button) return;
    const view = button.dataset.view;
    if (view !== 'all' && view !== 'uncolored' && view !== 'colored') return;
    state.view = view;
    state.albumId = null;
    renderAlbums();
    document.querySelectorAll('#views .view').forEach((node) => node.classList.remove('active'));
    button.classList.add('active');
    state.search = '';
    $input('searchInput').value = '';
    resetFilters();
    void loadPhotos().catch((error) => toast(String(error), 'error'));
  });

  $('#albumList').addEventListener('click', (event) => {
    const target = event.target as HTMLElement;
    const rename = target.closest('[data-album-rename]') as HTMLElement | null;
    if (rename?.dataset.albumRename) {
      const album = state.albums.find((item) => item.id === rename.dataset.albumRename);
      if (!album) return;
      const name = window.prompt('重命名相册', album.name);
      if (name === null || !name.trim()) return;
      void apiPatch(`/api/albums/${album.id}`, { name: name.trim() })
        .then(async () => {
          await loadAlbums();
          toast('相册已重命名', 'ok');
        })
        .catch((error) => toast(String(error), 'error'));
      return;
    }
    const del = target.closest('[data-album-delete]') as HTMLElement | null;
    if (del?.dataset.albumDelete) {
      const album = state.albums.find((item) => item.id === del.dataset.albumDelete);
      if (!album) return;
      void confirmAction({
        title: '删除相册',
        html: `<p>删除相册「${escapeHtml(album.name)}」？照片、评分、标签和编辑都不会被删除。</p>`,
        okText: '删除相册',
      }).then(async (ok) => {
        if (!ok) return;
        await apiDelete(`/api/albums/${album.id}`);
        if (state.albumId === album.id) {
          state.albumId = null;
          resetFilters();
        }
        await Promise.all([loadAlbums(), loadPhotos(), loadStatus()]);
        toast('相册已删除，照片保留在照片库中', 'ok');
      }).catch((error) => toast(String(error), 'error'));
      return;
    }
    const main = target.closest('[data-album]') as HTMLElement | null;
    if (main?.dataset.album) {
      void selectAlbum(main.dataset.album).catch((error) => toast(String(error), 'error'));
    }
  });

  $('#newAlbumBtn').addEventListener('click', () => {
    const name = window.prompt('新相册名称');
    if (name === null || !name.trim()) return;
    void createAlbum(name.trim(), true)
      .then(async (album) => {
        await loadPhotos();
        toast(`相册「${album.name}」已创建${targetIds().length ? '并加入当前照片' : ''}`, 'ok');
      })
      .catch((error) => toast(String(error), 'error'));
  });
  $('#addToAlbumBtn').addEventListener('click', () => {
    void addSelectionToAlbum().catch((error) => toast(String(error), 'error'));
  });
  $('#removeFromAlbumBtn').addEventListener('click', () => {
    void removeSelectionFromAlbum().catch((error) => toast(String(error), 'error'));
  });
  $('#albumDialogOk').addEventListener('click', (event) => {
    event.preventDefault();
    void submitAlbumDialog();
  });
  $('#albumDialogCancel').addEventListener('click', (event) => {
    event.preventDefault();
    ($('albumDialog') as HTMLDialogElement).close();
  });

  $input('searchInput').addEventListener(
    'input',
    debounce(() => {
      state.search = $input('searchInput').value;
      resetFilters();
      void loadPhotos().catch((error) => toast(String(error), 'error'));
    }, 280),
  );
  $select('scoreKind').addEventListener('change', () => {
    state.scoreKind = $select('scoreKind').value as ScoreKind;
    resetFilters();
    void loadPhotos().catch((error) => toast(String(error), 'error'));
  });
  $select('minScore').addEventListener('change', () => {
    state.minScore = $select('minScore').value;
    resetFilters();
    void loadPhotos().catch((error) => toast(String(error), 'error'));
  });
  $select('sort').addEventListener('change', () => {
    state.sort = $select('sort').value;
    resetFilters();
    void loadPhotos().catch((error) => toast(String(error), 'error'));
  });

  $('#grid').addEventListener('click', (event) => {
    const target = event.target as HTMLElement;
    const tag = target.closest('[data-tag]') as HTMLElement | null;
    if (tag?.dataset.tag) {
      $input('searchInput').value = tag.dataset.tag;
      state.search = tag.dataset.tag;
      resetFilters();
      void loadPhotos().catch((error) => toast(String(error), 'error'));
      return;
    }
    if (target.closest('[data-select]') || target.closest('.card-check')) return;
    const card = target.closest('[data-photo]') as HTMLElement | null;
    if (!card) return;
    const id = card.dataset.photo!;
    if (event.ctrlKey || event.metaKey) {
      if (state.selected.has(id)) state.selected.delete(id);
      else state.selected.add(id);
      renderGrid();
      return;
    }
    if (target.closest('.card-thumb')) {
      state.selected.clear();
      state.selected.add(id);
      void openPhoto(id)
        .then(() => {
          const photo = state.detail?.photo;
          const mode = photo?.appliedCrop ? 'crop' : photo?.appliedPlan ? 'adjusted' : 'base';
          return openViewer(id, mode);
        })
        .catch((error) => toast(error instanceof Error ? error.message : String(error), 'error'));
      return;
    }
    state.selected.clear();
    state.selected.add(id);
    void openPhoto(id).catch((error) => toast(String(error), 'error'));
  });
  $('#grid').addEventListener('change', (event) => {
    const input = event.target as HTMLInputElement;
    if (!input.matches('[data-select]')) return;
    const id = input.dataset.select!;
    if (input.checked) state.selected.add(id);
    else state.selected.delete(id);
    renderSelectionBar();
    renderGrid();
  });

  $('#clearSelection').addEventListener('click', () => {
    state.selected.clear();
    renderGrid();
  });
  $('#batchLocal').addEventListener('click', () => {
    void batchLocal().catch((error) => toast(String(error), 'error'));
  });
  $('#selectAllBtn').addEventListener('click', () => {
    void selectAllFiltered().catch((error) => toast(String(error), 'error'));
  });
  $('#batchAi').addEventListener('click', () => {
    void batchAi('score').catch((error) => toast(String(error), 'error'));
  });
  $('#batchTags').addEventListener('click', () => {
    void batchAi('tags').catch((error) => toast(String(error), 'error'));
  });
  $('#exportBtn').addEventListener('click', () => openExport());
  $('#importBtn').addEventListener('click', () => void importFolder());
  $('#emptyImport').addEventListener('click', () => void importFolder());
  $('#rescanBtn').addEventListener('click', () => {
    void apiPost<{ changed: number }>('/api/photos/rescan', {})
      .then(async (result) => {
        toast(`已检查原图，${result.changed} 张状态变化`, 'ok');
        await Promise.all([loadPhotos(), loadStatus()]);
        if (state.currentId) await refreshDetail({ keepPreview: true });
      })
      .catch((error) => toast(String(error), 'error'));
  });
  $('#settingsBtn').addEventListener('click', () => openSettings());
  $('#loadMore').addEventListener('click', () => {
    void loadPhotos(true).catch((error) => toast(String(error), 'error'));
  });

  $('#inspectorBody').addEventListener('click', (event) => {
    const target = event.target as HTMLElement;
    const previewMode = target.closest('[data-preview-mode]') as HTMLElement | null;
    if (previewMode?.dataset.previewMode) {
      void setPreviewMode(previewMode.dataset.previewMode as 'base' | 'adjusted' | 'crop');
      return;
    }
    const action = target.closest('[data-act]') as HTMLElement | null;
    if (!action) return;
    void runAction(action.dataset.act!, action).catch((error) => toast(error instanceof Error ? error.message : String(error), 'error'));
  });
  $('#inspectorBody').addEventListener('click', (event) => {
    const target = event.target as HTMLElement;
    if (target.closest('#previewStage') && !target.closest('button')) {
      void openViewer(state.currentId || undefined, viewerModeFromPreview());
    }
  });
  $('#inspectorBody').addEventListener('change', (event) => {
    const target = event.target as HTMLSelectElement;
    if (target.id !== 'cameraLook') return;
    const id = state.currentId;
    if (!id) return;
    target.disabled = true;
    void apiPatch<{ photo: Photo }>(`/api/photos/${id}/camera-look`, { mode: target.value })
      .then(async () => {
        state.previewMode = 'adjusted';
        state.previewCropApplied = false;
        await openPhoto(id, { keepPreview: true });
        toast('相机外观已更新', 'ok');
      })
      .catch((error) => toast(error instanceof Error ? error.message : String(error), 'error'))
      .finally(() => {
        target.disabled = false;
      });
  });
  $('#inspectorBody').addEventListener('input', (event) => {
    const input = event.target as HTMLInputElement;
    if (['cropX', 'cropY', 'cropW', 'cropH', 'cropAspect', 'cropReason'].includes(input.id)) {
      state.selectedCropPlanId = null;
      if (state.previewMode === 'crop') schedulePreview();
      return;
    }
    if (!input.matches('input[data-param]')) return;
    const key = input.dataset.param as keyof GradingParams;
    const value = Number(input.value);
    state.gradingDraft = { ...state.gradingDraft, [key]: value };
    state.selectedPlanId = null;
    state.previewMode = 'adjusted';
    state.previewCropApplied = false;
    updatePreviewModeButtons();
    const display = document.querySelector(`[data-val="${key}"]`);
    if (display) display.textContent = String(value);
    schedulePreview();
  });
  $('#inspectorBody').addEventListener('keydown', (event) => {
    const input = event.target as HTMLInputElement;
    if (event.key === 'Enter' && input.id === 'newTagInput') {
      event.preventDefault();
      void addTag().catch((error) => toast(String(error), 'error'));
    }
  });

  $('#jobClose').addEventListener('click', () => {
    $('#jobPanel').classList.add('hidden');
  });
  $('#jobCancel').addEventListener('click', () => {
    if (!state.activeJobId) return;
    void apiPost(`/api/jobs/${state.activeJobId}/cancel`, {})
      .then(() => toast('正在取消：不再启动后续任务', 'info'))
      .catch((error) => toast(String(error), 'error'));
  });
  $('#jobViewExport').addEventListener('click', () => {
    if (!state.lastExportId) return;
    void loadExportBatch(state.lastExportId).then(() => {
      const dialog = $('exportDialog') as HTMLDialogElement;
      if (!dialog.open) dialog.showModal();
    });
  });

  $('#pickExportDir').addEventListener('click', () => {
    void chooseDirectory('export').then((dir) => {
      if (dir) $input('exportDir').value = dir;
    });
  });
  $('#startExport').addEventListener('click', () => void startExport());
  $('#exportResult').addEventListener('click', (event) => {
    const target = (event.target as HTMLElement).closest('[data-act]') as HTMLElement | null;
    if (!target) return;
    void handleCaptionAction(target.dataset.act!, target).catch((error) =>
      toast(error instanceof Error ? error.message : String(error), 'error'),
    );
  });

  $('#pickDefaultExportDir').addEventListener('click', () => {
    void chooseDirectory('export').then((dir) => {
      if (dir) $input('defaultExportDir').value = dir;
    });
  });
  $('#pickLightroomDir').addEventListener('click', () => {
    void chooseDirectory('lightroom').then((dir) => {
      if (dir) $input('lightroomDir').value = dir;
    });
  });
  $('#providerFields').addEventListener('click', (event) => {
    const target = (event.target as HTMLElement).closest('[data-act]') as HTMLElement | null;
    if (!target) return;
    if (target.dataset.act === 'refresh-models') {
      void refreshOpenCodeModels().catch((error) => toast(error instanceof Error ? error.message : String(error), 'error'));
    } else if (target.dataset.act === 'detect-doubao') {
      void detectDoubao().catch((error) => toast(error instanceof Error ? error.message : String(error), 'error'));
    }
  });
  $('#saveSettings').addEventListener('click', (event) => {
    event.preventDefault();
    void saveSettings();
  });

  $('#confirmOk').addEventListener('click', (event) => {
    event.preventDefault();
    ($('confirmDialog') as HTMLDialogElement).close();
    confirmResolver?.(true);
    confirmResolver = null;
  });
  $('#confirmCancel').addEventListener('click', (event) => {
    event.preventDefault();
    ($('confirmDialog') as HTMLDialogElement).close();
    confirmResolver?.(false);
    confirmResolver = null;
  });
  $('confirmDialog').addEventListener('cancel', () => {
    confirmResolver?.(false);
    confirmResolver = null;
  });
  $('confirmDialog').addEventListener('close', () => {
    if (confirmResolver) {
      confirmResolver(false);
      confirmResolver = null;
    }
  });

  const viewerDialog = $('viewerDialog') as HTMLDialogElement;
  $('#viewerClose').addEventListener('click', () => closeViewer());
  $('#viewerPrev').addEventListener('click', () => void stepViewer(-1));
  $('#viewerNext').addEventListener('click', () => void stepViewer(1));
  document.querySelectorAll<HTMLElement>('[data-viewer-mode]').forEach((button) => {
    button.addEventListener('click', () => {
      const mode = button.dataset.viewerMode;
      if (mode === 'base' || mode === 'adjusted' || mode === 'crop') setViewerMode(mode);
    });
  });
  $('#viewerZoom').addEventListener('click', () => {
    setViewerZoom(state.viewerZoom === 'fit' ? 'actual' : 'fit');
  });
  viewerDialog.addEventListener('keydown', (event) => {
    if (event.key === 'ArrowLeft') {
      event.preventDefault();
      void stepViewer(-1);
    } else if (event.key === 'ArrowRight') {
      event.preventDefault();
      void stepViewer(1);
    }
  });
  viewerDialog.addEventListener('close', () => {
    state.viewerOpen = false;
    state.viewerAbort?.abort();
    state.viewerAbort = null;
    if (state.viewerUrl) {
      URL.revokeObjectURL(state.viewerUrl);
      state.viewerUrl = null;
    }
  });

  const exportDialog = $('exportDialog') as HTMLDialogElement;
  exportDialog.addEventListener('close', () => stopExportPolling());
}

async function init(): Promise<void> {
  bindEvents();
  try {
    await Promise.all([loadSettings(), loadStatus()]);
    $select('defaultFormat').value = settings().export.format;
    $input('defaultQuality').value = String(settings().export.quality);
    $input('exportDir').value = settings().export.defaultDir;
    await loadPhotos();
    await loadAlbums();
  } catch (error) {
    toast(error instanceof Error ? error.message : String(error), 'error');
  }
}

void init();
