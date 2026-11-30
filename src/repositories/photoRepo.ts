import type Database from 'better-sqlite3';
import crypto from 'node:crypto';
import fs from 'node:fs';
import type {
  AiScore,
  CameraLook,
  CameraLookMode,
  CropPlan,
  GradingPlan,
  GradingParams,
  LocalScore,
  ManualScore,
  Photo,
  PhotoListQuery,
  PhotoListResult,
  ScoreKind,
  Tag,
  TokenUsage,
} from '../domain/types';
import { AI_PROMPT_VERSION, LOCAL_ALGORITHM_VERSION } from '../domain/types';

interface PhotoRow {
  id: string;
  path: string;
  filename: string;
  ext: string;
  content_hash: string;
  file_size: number;
  width: number | null;
  height: number | null;
  orientation: number | null;
  imported_at: string;
  updated_at: string;
  missing: number;
  colored: number;
  camera_make: string | null;
  camera_model: string | null;
  camera_look: CameraLookMode;
}

interface LocalRow {
  photo_id: string;
  score: number;
  details_json: string;
  algorithm_version: string;
  threshold_hash: string;
  content_hash: string;
  created_at: string;
}

interface AiRow {
  photo_id: string;
  score: number;
  reason: string;
  dimensions_json: string;
  provider: string;
  model: string;
  prompt_version: string;
  content_hash: string;
  usage_json: string | null;
  created_at: string;
}

interface ManualRow {
  photo_id: string;
  score: number;
  note: string | null;
  created_at: string;
  updated_at: string;
}

interface TagRow {
  id: number;
  photo_id: string;
  name: string;
  normalized: string;
  source: 'ai' | 'manual';
  created_at: string;
}

interface PlanRow {
  id: string;
  photo_id: string;
  schema_version: number;
  params_json: string;
  source: GradingPlan['source'];
  style_name: string | null;
  style_reason: string | null;
  provider: string | null;
  model: string | null;
  content_hash: string | null;
  usage_json: string | null;
  applied?: number;
  created_at: string;
}

interface CropRow {
  id: string;
  photo_id: string;
  x: number;
  y: number;
  width: number;
  height: number;
  aspect: string;
  reason: string;
  confidence: number | null;
  source: 'ai' | 'manual';
  content_hash: string | null;
  usage_json: string | null;
  applied?: number;
  created_at: string;
}

function parseJson<T>(value: string | null, fallback: T): T {
  if (!value) return fallback;
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}

function mapLocal(row: LocalRow, currentHash: string, currentThresholdHash: string): LocalScore {
  const details = parseJson<LocalScore['details']>(row.details_json, {} as LocalScore['details']);
  return {
    photoId: row.photo_id,
    score: row.score,
    details,
    contentHash: row.content_hash,
    createdAt: row.created_at,
    stale:
      row.content_hash !== currentHash ||
      row.threshold_hash !== currentThresholdHash ||
      row.details_json.length === 0 ||
      details.algorithmVersion !== LOCAL_ALGORITHM_VERSION,
  };
}

function mapAi(row: AiRow, currentHash: string): AiScore {
  return {
    photoId: row.photo_id,
    score: row.score,
    reason: row.reason,
    dimensions: parseJson(row.dimensions_json, {}),
    contentHash: row.content_hash,
    provider: row.provider,
    model: row.model,
    promptVersion: row.prompt_version,
    usage: parseJson<TokenUsage | null>(row.usage_json, null),
    createdAt: row.created_at,
    stale: row.content_hash !== currentHash || row.prompt_version !== AI_PROMPT_VERSION,
  };
}

export function mapPlanRow(row: PlanRow): GradingPlan {
  return {
    id: row.id,
    photoId: row.photo_id,
    schemaVersion: row.schema_version,
    params: parseJson<GradingParams>(row.params_json, {} as GradingParams),
    source: row.source,
    styleName: row.style_name,
    styleReason: row.style_reason,
    provider: row.provider,
    model: row.model,
    contentHash: row.content_hash,
    usage: parseJson<TokenUsage | null>(row.usage_json, null),
    applied: row.applied === 1,
    createdAt: row.created_at,
  };
}

export function mapCropRow(row: CropRow): CropPlan {
  return {
    id: row.id,
    photoId: row.photo_id,
    x: row.x,
    y: row.y,
    width: row.width,
    height: row.height,
    aspect: row.aspect,
    reason: row.reason,
    confidence: row.confidence,
    source: row.source,
    contentHash: row.content_hash,
    usage: parseJson<TokenUsage | null>(row.usage_json, null),
    applied: row.applied === 1,
    createdAt: row.created_at,
  };
}

function buildFilter(query: PhotoListQuery): { where: string; params: unknown[] } {
  const clauses: string[] = [];
  const params: unknown[] = [];
  if (query.view === 'colored') clauses.push('p.colored = 1');
  if (query.view === 'uncolored') clauses.push('p.colored = 0');
  const search = query.search?.trim();
  if (search) {
    const like = `%${search.replace(/[%_]/g, (c) => `\\${c}`)}%`;
    clauses.push(
      `(p.filename LIKE ? ESCAPE '\\' OR p.path LIKE ? ESCAPE '\\' OR EXISTS (
         SELECT 1 FROM tags st WHERE st.photo_id = p.id AND st.name LIKE ? ESCAPE '\\'
       ))`,
    );
    params.push(like, like, like);
  }
  const tag = query.tag?.trim();
  if (tag) {
    clauses.push(
      `EXISTS (SELECT 1 FROM tags tt WHERE tt.photo_id = p.id AND tt.normalized = ?)`,
    );
    params.push(tag.toLowerCase());
  }
  if (query.albumId) {
    clauses.push(
      `EXISTS (SELECT 1 FROM album_photos ap WHERE ap.photo_id = p.id AND ap.album_id = ?)`,
    );
    params.push(query.albumId);
  }
  const scoreKind = query.scoreKind || 'effective';
  if (query.minScore !== undefined && query.minScore !== null) {
    const scoreExpr =
      scoreKind === 'local' ? 'ls.score' : scoreKind === 'ai' ? 'ascore.score' : 'COALESCE(ms.score, ascore.score, ls.score)';
    clauses.push(`${scoreExpr} >= ?`);
    params.push(query.minScore);
  }
  return { where: clauses.length ? `WHERE ${clauses.join(' AND ')}` : '', params };
}

function scoreExpr(kind: ScoreKind): string {
  if (kind === 'local') return 'ls.score';
  if (kind === 'ai') return 'ascore.score';
  return 'COALESCE(ms.score, ascore.score, ls.score)';
}

const BASE_FROM = `
  FROM photos p
  LEFT JOIN local_scores ls ON ls.photo_id = p.id
  LEFT JOIN ai_scores ascore ON ascore.photo_id = p.id
  LEFT JOIN manual_scores ms ON ms.photo_id = p.id
  LEFT JOIN photo_grading pg ON pg.photo_id = p.id
  LEFT JOIN photo_crop pc ON pc.photo_id = p.id
`;

export class PhotoRepository {
  constructor(
    private readonly db: Database.Database,
    private readonly thresholdHash: () => string,
  ) {}

  importOrUpdate(input: {
    path: string;
    filename: string;
    ext: string;
    contentHash: string;
    fileSize: number;
    width: number | null;
    height: number | null;
    orientation: number | null;
    cameraMake?: string | null;
    cameraModel?: string | null;
    importedAt: string;
  }): { id: string; isNew: boolean; hashChanged: boolean } {
    const existing = this.db
      .prepare('SELECT id, content_hash FROM photos WHERE path = ?')
      .get(input.path) as { id: string; content_hash: string } | undefined;
    if (existing) {
      const hashChanged = existing.content_hash !== input.contentHash;
      this.db
        .prepare(
          `UPDATE photos SET filename = ?, ext = ?, content_hash = ?, file_size = ?, width = ?,
             height = ?, orientation = ?, updated_at = ?, missing = 0,
             camera_make = COALESCE(?, camera_make), camera_model = COALESCE(?, camera_model)
           WHERE id = ?`,
        )
        .run(
          input.filename,
          input.ext,
          input.contentHash,
          input.fileSize,
          input.width,
          input.height,
          input.orientation,
          input.importedAt,
          input.cameraMake ?? null,
          input.cameraModel ?? null,
          existing.id,
        );
      if (hashChanged) {
        // Derived data from the old bytes must not be presented as current.
        this.db.prepare('DELETE FROM ai_cache WHERE photo_id = ?').run(existing.id);
        this.db.prepare('DELETE FROM camera_looks WHERE photo_id = ?').run(existing.id);
      }
      return { id: existing.id, isNew: false, hashChanged };
    }
    const id = crypto.randomUUID();
    this.db
      .prepare(
        `INSERT INTO photos (id, path, filename, ext, content_hash, file_size, width, height,
           orientation, camera_make, camera_model, imported_at, updated_at, missing, colored)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0)`,
      )
      .run(
        id,
        input.path,
        input.filename,
        input.ext,
        input.contentHash,
        input.fileSize,
        input.width,
        input.height,
        input.orientation,
        input.cameraMake ?? null,
        input.cameraModel ?? null,
        input.importedAt,
        input.importedAt,
      );
    return { id, isNew: true, hashChanged: false };
  }

  getRow(id: string): PhotoRow | undefined {
    return this.db.prepare('SELECT * FROM photos WHERE id = ?').get(id) as PhotoRow | undefined;
  }

  getRowByPath(filePath: string): PhotoRow | undefined {
    return this.db.prepare('SELECT * FROM photos WHERE path = ?').get(filePath) as
      | PhotoRow
      | undefined;
  }

  refreshMissing(id: string): boolean {
    const row = this.getRow(id);
    if (!row) return true;
    return this.isMissing(row);
  }

  private isMissing(row: PhotoRow): boolean {
    const missing = !fs.existsSync(row.path);
    if (Boolean(row.missing) !== missing) {
      this.db.prepare('UPDATE photos SET missing = ? WHERE id = ?').run(missing ? 1 : 0, row.id);
      row.missing = missing ? 1 : 0;
    }
    return missing;
  }

  rescanMissing(): number {
    const rows = this.db.prepare('SELECT id, path, missing FROM photos').all() as Array<{
      id: string;
      path: string;
      missing: number;
    }>;
    let changed = 0;
    const update = this.db.prepare('UPDATE photos SET missing = ? WHERE id = ?');
    this.db.transaction(() => {
      for (const row of rows) {
        const missing = !fs.existsSync(row.path);
        if (Boolean(row.missing) !== missing) {
          update.run(missing ? 1 : 0, row.id);
          changed += 1;
        }
      }
    })();
    return changed;
  }

  setColored(id: string, colored: boolean): void {
    this.db.prepare('UPDATE photos SET colored = ? WHERE id = ?').run(colored ? 1 : 0, id);
  }

  setCameraLook(id: string, mode: CameraLookMode): void {
    this.db.prepare('UPDATE photos SET camera_look = ? WHERE id = ?').run(mode, id);
  }

  getCameraLook(photoId: string, contentHash: string): CameraLook | null {
    const row = this.db
      .prepare('SELECT look_json, content_hash FROM camera_looks WHERE photo_id = ?')
      .get(photoId) as { look_json: string; content_hash: string } | undefined;
    if (!row || row.content_hash !== contentHash) return null;
    try {
      const parsed = JSON.parse(row.look_json) as CameraLook;
      if (
        parsed.version !== 'camera-lut-v1' ||
        !Array.isArray(parsed.lut) ||
        parsed.lut.length !== 3 ||
        parsed.lut.some((channel) => !Array.isArray(channel) || channel.length !== 256)
      ) {
        return null;
      }
      return parsed;
    } catch {
      return null;
    }
  }

  saveCameraLook(photoId: string, contentHash: string, look: CameraLook): void {
    this.db
      .prepare(
        `INSERT INTO camera_looks (photo_id, content_hash, look_json, created_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(photo_id) DO UPDATE SET
           content_hash = excluded.content_hash,
           look_json = excluded.look_json,
           created_at = excluded.created_at`,
      )
      .run(photoId, contentHash, JSON.stringify(look), look.createdAt);
  }

  delete(id: string): void {
    this.db.prepare('DELETE FROM photos WHERE id = ?').run(id);
  }

  get(id: string): Photo | null {
    const row = this.getRow(id);
    if (!row) return null;
    return this.hydrate([row], this.thresholdHash())[0] || null;
  }

  getMany(ids: string[]): Photo[] {
    if (ids.length === 0) return [];
    const placeholders = ids.map(() => '?').join(',');
    const rows = this.db
      .prepare(`SELECT * FROM photos WHERE id IN (${placeholders})`)
      .all(...ids) as PhotoRow[];
    const byId = new Map(this.hydrate(rows, this.thresholdHash()).map((p) => [p.id, p]));
    return ids.map((id) => byId.get(id)).filter((p): p is Photo => Boolean(p));
  }

  list(query: PhotoListQuery): PhotoListResult {
    const thresholdHash = this.thresholdHash();
    const { where, params } = buildFilter(query);
    const kind = query.scoreKind || 'effective';
    const sort =
      query.sort === 'score-asc'
        ? `${scoreExpr(kind)} ASC NULLS LAST, p.imported_at DESC`
        : query.sort === 'name'
          ? 'p.filename COLLATE NOCASE ASC'
          : query.sort === 'newest'
            ? 'p.imported_at DESC'
            : query.sort === 'imported'
              ? 'p.imported_at ASC'
              : `${scoreExpr(kind)} DESC NULLS LAST, p.imported_at DESC`;

    const limit = Math.max(1, Math.min(query.limit ?? 300, 2000));
    const offset = Math.max(0, query.offset ?? 0);
    const rows = this.db
      .prepare(`SELECT p.* ${BASE_FROM} ${where} ORDER BY ${sort} LIMIT ? OFFSET ?`)
      .all(...params, limit, offset) as PhotoRow[];
    const totalRow = this.db
      .prepare(`SELECT COUNT(*) AS count ${BASE_FROM} ${where}`)
      .get(...params) as { count: number };

    const counts = this.db
      .prepare(
        `SELECT COUNT(*) AS all_count,
           SUM(CASE WHEN colored = 0 THEN 1 ELSE 0 END) AS uncolored,
           SUM(CASE WHEN colored = 1 THEN 1 ELSE 0 END) AS colored
         FROM photos`,
      )
      .get() as { all_count: number; uncolored: number; colored: number };

    const items = this.hydrate(rows, thresholdHash);
    const searchNorm = query.search?.trim().toLowerCase();
    if (searchNorm) {
      for (const photo of items) {
        photo.matchedTags = photo.tags
          .filter((tag) => tag.name.toLowerCase().includes(searchNorm))
          .map((tag) => tag.name);
      }
    }
    return {
      items,
      total: totalRow.count,
      counts: {
        all: counts.all_count || 0,
        uncolored: counts.uncolored || 0,
        colored: counts.colored || 0,
      },
    };
  }

  private hydrate(rows: PhotoRow[], thresholdHash: string): Photo[] {
    if (rows.length === 0) return [];
    const ids = rows.map((r) => r.id);
    const placeholders = ids.map(() => '?').join(',');
    const localRows = this.db
      .prepare(`SELECT * FROM local_scores WHERE photo_id IN (${placeholders})`)
      .all(...ids) as LocalRow[];
    const aiRows = this.db
      .prepare(`SELECT * FROM ai_scores WHERE photo_id IN (${placeholders})`)
      .all(...ids) as AiRow[];
    const manualRows = this.db
      .prepare(`SELECT * FROM manual_scores WHERE photo_id IN (${placeholders})`)
      .all(...ids) as ManualRow[];
    const tagRows = this.db
      .prepare(`SELECT * FROM tags WHERE photo_id IN (${placeholders}) ORDER BY id ASC`)
      .all(...ids) as TagRow[];
    const gradingRows = this.db
      .prepare(
        `SELECT gp.*, 1 AS applied FROM photo_grading pg JOIN grading_plans gp ON gp.id = pg.plan_id
         WHERE pg.photo_id IN (${placeholders})`,
      )
      .all(...ids) as PlanRow[];
    const cropRows = this.db
      .prepare(
        `SELECT cp.*, 1 AS applied FROM photo_crop pc JOIN crop_plans cp ON cp.id = pc.plan_id
         WHERE pc.photo_id IN (${placeholders})`,
      )
      .all(...ids) as CropRow[];

    const localBy = new Map(localRows.map((r) => [r.photo_id, r]));
    const aiBy = new Map(aiRows.map((r) => [r.photo_id, r]));
    const manualBy = new Map(manualRows.map((r) => [r.photo_id, r]));
    const tagsBy = new Map<string, Tag[]>();
    for (const row of tagRows) {
      const list = tagsBy.get(row.photo_id) || [];
      list.push({
        id: row.id,
        photoId: row.photo_id,
        name: row.name,
        source: row.source,
        createdAt: row.created_at,
      });
      tagsBy.set(row.photo_id, list);
    }
    const planById = new Map(gradingRows.map((r) => [r.photo_id, mapPlanRow(r)]));
    const cropById = new Map(cropRows.map((r) => [r.photo_id, mapCropRow(r)]));

    return rows.map((row) => {
      const localRow = localBy.get(row.id);
      const aiRow = aiBy.get(row.id);
      const manualRow = manualBy.get(row.id);
      const local = localRow ? mapLocal(localRow, row.content_hash, thresholdHash) : null;
      const ai = aiRow ? mapAi(aiRow, row.content_hash) : null;
      const manual: ManualScore | null = manualRow
        ? {
            photoId: manualRow.photo_id,
            score: manualRow.score,
            note: manualRow.note,
            createdAt: manualRow.created_at,
            updatedAt: manualRow.updated_at,
          }
        : null;
      const missing = this.isMissing(row);
      return {
        id: row.id,
        path: row.path,
        filename: row.filename,
        ext: row.ext,
        contentHash: row.content_hash,
        fileSize: row.file_size,
        width: row.width,
        height: row.height,
        orientation: row.orientation,
        cameraMake: row.camera_make ?? null,
        cameraModel: row.camera_model ?? null,
        cameraLook: row.camera_look || 'auto',
        importedAt: row.imported_at,
        updatedAt: row.updated_at,
        missing,
        colored: Boolean(row.colored),
        appliedPlanId: planById.get(row.id)?.id ?? null,
        appliedCropPlanId: cropById.get(row.id)?.id ?? null,
        localScore: local,
        aiScore: ai,
        manualScore: manual,
        effectiveScore: manual?.score ?? ai?.score ?? local?.score ?? null,
        tags: tagsBy.get(row.id) || [],
        appliedPlan: planById.get(row.id) || null,
        appliedCrop: cropById.get(row.id) || null,
      };
    });
  }
}
