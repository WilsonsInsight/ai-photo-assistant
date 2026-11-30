import type Database from 'better-sqlite3';
import crypto from 'node:crypto';
import { now } from '../db/database';
import {
  GRADING_SCHEMA_VERSION,
  NEUTRAL_GRADING_PARAMS,
  type CropPlan,
  type GradingParams,
  type GradingPlan,
  type GradingSource,
} from '../domain/types';
import { mapCropRow, mapPlanRow } from './photoRepo';

export function isNeutralParams(params: GradingParams): boolean {
  return (Object.keys(NEUTRAL_GRADING_PARAMS) as Array<keyof GradingParams>).every(
    (key) => Math.abs(params[key] - NEUTRAL_GRADING_PARAMS[key]) < 1e-6,
  );
}

export class GradingRepository {
  constructor(private readonly db: Database.Database) {}

  createPlan(input: {
    photoId: string;
    params: GradingParams;
    source: GradingSource;
    styleName?: string | null;
    styleReason?: string | null;
    provider?: string | null;
    model?: string | null;
    contentHash?: string | null;
    usage?: GradingPlan['usage'];
  }): GradingPlan {
    const id = crypto.randomUUID();
    const createdAt = now();
    this.db
      .prepare(
        `INSERT INTO grading_plans (id, photo_id, schema_version, params_json, source, style_name,
           style_reason, provider, model, content_hash, usage_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.photoId,
        GRADING_SCHEMA_VERSION,
        JSON.stringify(input.params),
        input.source,
        input.styleName ?? null,
        input.styleReason ?? null,
        input.provider ?? null,
        input.model ?? null,
        input.contentHash ?? null,
        input.usage ? JSON.stringify(input.usage) : null,
        createdAt,
      );
    return this.getPlan(id)!;
  }

  getPlan(id: string): GradingPlan | null {
    const row = this.db
      .prepare(
        `SELECT gp.*, (SELECT 1 FROM photo_grading pg WHERE pg.plan_id = gp.id) AS applied
         FROM grading_plans gp WHERE gp.id = ?`,
      )
      .get(id) as Parameters<typeof mapPlanRow>[0] | undefined;
    return row ? mapPlanRow(row) : null;
  }

  listPlans(photoId: string): GradingPlan[] {
    const rows = this.db
      .prepare(
        `SELECT gp.*, (SELECT 1 FROM photo_grading pg WHERE pg.plan_id = gp.id) AS applied
         FROM grading_plans gp WHERE gp.photo_id = ? ORDER BY gp.created_at DESC`,
      )
      .all(photoId) as Array<Parameters<typeof mapPlanRow>[0]>;
    return rows.map(mapPlanRow);
  }

  getApplied(photoId: string): GradingPlan | null {
    const row = this.db
      .prepare(
        `SELECT gp.*, 1 AS applied FROM photo_grading pg JOIN grading_plans gp ON gp.id = pg.plan_id
         WHERE pg.photo_id = ?`,
      )
      .get(photoId) as Parameters<typeof mapPlanRow>[0] | undefined;
    return row ? mapPlanRow(row) : null;
  }

  applyPlan(photoId: string, planId: string): GradingPlan {
    const plan = this.getPlan(planId);
    if (!plan || plan.photoId !== photoId) throw new Error('调色方案不存在或不属于该照片');
    if (isNeutralParams(plan.params)) {
      this.clearApplied(photoId);
      return plan;
    }
    const timestamp = now();
    this.db.transaction(() => {
      this.db
        .prepare(
          `INSERT INTO photo_grading (photo_id, plan_id, applied_at) VALUES (?, ?, ?)
           ON CONFLICT(photo_id) DO UPDATE SET plan_id = excluded.plan_id, applied_at = excluded.applied_at`,
        )
        .run(photoId, planId, timestamp);
      this.db.prepare('UPDATE photos SET colored = 1 WHERE id = ?').run(photoId);
    })();
    return plan;
  }

  clearApplied(photoId: string): void {
    this.db.transaction(() => {
      this.db.prepare('DELETE FROM photo_grading WHERE photo_id = ?').run(photoId);
      this.db.prepare('UPDATE photos SET colored = 0 WHERE id = ?').run(photoId);
    })();
  }

  createCropPlan(input: {
    photoId: string;
    x: number;
    y: number;
    width: number;
    height: number;
    aspect: string;
    reason: string;
    confidence?: number | null;
    source: 'ai' | 'manual';
    contentHash?: string | null;
    usage?: CropPlan['usage'];
  }): CropPlan {
    const id = crypto.randomUUID();
    const createdAt = now();
    this.db
      .prepare(
        `INSERT INTO crop_plans (id, photo_id, x, y, width, height, aspect, reason, confidence,
           source, content_hash, usage_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.photoId,
        input.x,
        input.y,
        input.width,
        input.height,
        input.aspect,
        input.reason,
        input.confidence ?? null,
        input.source,
        input.contentHash ?? null,
        input.usage ? JSON.stringify(input.usage) : null,
        createdAt,
      );
    return this.getCropPlan(id)!;
  }

  getCropPlan(id: string): CropPlan | null {
    const row = this.db
      .prepare(
        `SELECT cp.*, (SELECT 1 FROM photo_crop pc WHERE pc.plan_id = cp.id) AS applied
         FROM crop_plans cp WHERE cp.id = ?`,
      )
      .get(id) as Parameters<typeof mapCropRow>[0] | undefined;
    return row ? mapCropRow(row) : null;
  }

  listCropPlans(photoId: string): CropPlan[] {
    const rows = this.db
      .prepare(
        `SELECT cp.*, (SELECT 1 FROM photo_crop pc WHERE pc.plan_id = cp.id) AS applied
         FROM crop_plans cp WHERE cp.photo_id = ? ORDER BY cp.created_at DESC`,
      )
      .all(photoId) as Array<Parameters<typeof mapCropRow>[0]>;
    return rows.map(mapCropRow);
  }

  getAppliedCrop(photoId: string): CropPlan | null {
    const row = this.db
      .prepare(
        `SELECT cp.*, 1 AS applied FROM photo_crop pc JOIN crop_plans cp ON cp.id = pc.plan_id
         WHERE pc.photo_id = ?`,
      )
      .get(photoId) as Parameters<typeof mapCropRow>[0] | undefined;
    return row ? mapCropRow(row) : null;
  }

  applyCrop(photoId: string, planId: string): CropPlan {
    const plan = this.getCropPlan(planId);
    if (!plan || plan.photoId !== photoId) throw new Error('裁切方案不存在或不属于该照片');
    this.db
      .prepare(
        `INSERT INTO photo_crop (photo_id, plan_id, applied_at) VALUES (?, ?, ?)
         ON CONFLICT(photo_id) DO UPDATE SET plan_id = excluded.plan_id, applied_at = excluded.applied_at`,
      )
      .run(photoId, planId, now());
    return plan;
  }

  clearCrop(photoId: string): void {
    this.db.prepare('DELETE FROM photo_crop WHERE photo_id = ?').run(photoId);
  }
}
