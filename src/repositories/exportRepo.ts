import type Database from 'better-sqlite3';
import crypto from 'node:crypto';
import { now } from '../db/database';
import type {
  Caption,
  ExportBatch,
  ExportItem,
  ExportKind,
  TokenUsage,
} from '../domain/types';

function mapCaption(row: {
  id: string;
  export_id: string;
  text: string | null;
  status: Caption['status'];
  provider: string | null;
  model: string | null;
  usage_json: string | null;
  error: string | null;
  edited: number;
  created_at: string;
  updated_at: string;
}): Caption {
  return {
    id: row.id,
    exportId: row.export_id,
    text: row.text,
    status: row.status,
    provider: row.provider,
    model: row.model,
    usage: row.usage_json ? (JSON.parse(row.usage_json) as TokenUsage) : null,
    error: row.error,
    edited: Boolean(row.edited),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export class ExportRepository {
  constructor(private readonly db: Database.Database) {}

  create(input: {
    kind: ExportKind;
    outputDir: string;
    format: string;
    quality: number;
    total: number;
  }): string {
    const id = crypto.randomUUID();
    this.db
      .prepare(
        `INSERT INTO exports (id, kind, output_dir, format, quality, status, total, succeeded, failed, created_at)
         VALUES (?, ?, ?, ?, ?, 'running', ?, 0, 0, ?)`,
      )
      .run(id, input.kind, input.outputDir, input.format, input.quality, input.total, now());
    return id;
  }

  addItem(input: {
    exportId: string;
    photoId: string;
    planId: string | null;
    cropPlanId: string | null;
  }): number {
    const info = this.db
      .prepare(
        `INSERT INTO export_items (export_id, photo_id, status, plan_id, crop_plan_id)
         VALUES (?, ?, 'pending', ?, ?)`,
      )
      .run(input.exportId, input.photoId, input.planId, input.cropPlanId);
    return Number(info.lastInsertRowid);
  }

  setItem(
    itemId: number,
    status: ExportItem['status'],
    outputPath: string | null,
    error: string | null,
  ): void {
    this.db
      .prepare('UPDATE export_items SET status = ?, output_path = ?, error = ? WHERE id = ?')
      .run(status, outputPath, error, itemId);
  }

  finish(exportId: string, succeeded: number, failed: number): void {
    const status = failed === 0 ? 'completed' : succeeded > 0 ? 'partial' : 'failed';
    this.db
      .prepare(
        `UPDATE exports SET status = ?, succeeded = ?, failed = ?, finished_at = ? WHERE id = ?`,
      )
      .run(status, succeeded, failed, now(), exportId);
  }

  setStatus(exportId: string, status: string, succeeded: number, failed: number): void {
    this.db
      .prepare(
        `UPDATE exports SET status = ?, succeeded = ?, failed = ?, finished_at = ? WHERE id = ?`,
      )
      .run(status, succeeded, failed, now(), exportId);
  }

  get(exportId: string): (ExportBatch & { items: ExportItem[] }) | null {
    const row = this.db.prepare('SELECT * FROM exports WHERE id = ?').get(exportId) as
      | {
          id: string;
          kind: ExportKind;
          output_dir: string;
          format: string;
          quality: number;
          status: string;
          total: number;
          succeeded: number;
          failed: number;
          created_at: string;
          finished_at: string | null;
        }
      | undefined;
    if (!row) return null;
    const itemRows = this.db
      .prepare('SELECT * FROM export_items WHERE export_id = ? ORDER BY id ASC')
      .all(exportId) as Array<{
      id: number;
      export_id: string;
      photo_id: string;
      status: ExportItem['status'];
      output_path: string | null;
      error: string | null;
      plan_id: string | null;
      crop_plan_id: string | null;
    }>;
    const captionRow = this.db.prepare('SELECT * FROM captions WHERE export_id = ?').get(exportId) as
      | Parameters<typeof mapCaption>[0]
      | undefined;
    return {
      id: row.id,
      kind: row.kind,
      outputDir: row.output_dir,
      format: row.format,
      quality: row.quality,
      status: row.status,
      total: row.total,
      succeeded: row.succeeded,
      failed: row.failed,
      createdAt: row.created_at,
      finishedAt: row.finished_at,
      caption: captionRow ? mapCaption(captionRow) : null,
      items: itemRows.map((item) => ({
        id: item.id,
        exportId: item.export_id,
        photoId: item.photo_id,
        status: item.status,
        outputPath: item.output_path,
        error: item.error,
        planId: item.plan_id,
        cropPlanId: item.crop_plan_id,
      })),
    };
  }

  list(limit = 30): ExportBatch[] {
    const rows = this.db
      .prepare('SELECT id FROM exports ORDER BY created_at DESC LIMIT ?')
      .all(limit) as Array<{ id: string }>;
    return rows
      .map((row) => this.get(row.id))
      .filter((row): row is ExportBatch & { items: ExportItem[] } => Boolean(row))
      .map(({ items: _items, ...batch }) => batch);
  }

  successItems(exportId: string): ExportItem[] {
    const rows = this.db
      .prepare(`SELECT * FROM export_items WHERE export_id = ? AND status = 'success' ORDER BY id ASC`)
      .all(exportId) as Array<{
      id: number;
      export_id: string;
      photo_id: string;
      status: ExportItem['status'];
      output_path: string | null;
      error: string | null;
      plan_id: string | null;
      crop_plan_id: string | null;
    }>;
    return rows.map((item) => ({
      id: item.id,
      exportId: item.export_id,
      photoId: item.photo_id,
      status: item.status,
      outputPath: item.output_path,
      error: item.error,
      planId: item.plan_id,
      cropPlanId: item.crop_plan_id,
    }));
  }

  createCaption(exportId: string): Caption {
    const id = crypto.randomUUID();
    const timestamp = now();
    this.db
      .prepare(
        `INSERT INTO captions (id, export_id, text, status, provider, model, usage_json, error, edited, created_at, updated_at)
         VALUES (?, ?, NULL, 'pending', NULL, NULL, NULL, NULL, 0, ?, ?)
         ON CONFLICT(export_id) DO UPDATE SET status = 'pending', error = NULL, updated_at = excluded.updated_at`,
      )
      .run(id, exportId, timestamp, timestamp);
    return this.getCaption(exportId)!;
  }

  getCaption(exportId: string): Caption | null {
    const row = this.db.prepare('SELECT * FROM captions WHERE export_id = ?').get(exportId) as
      | Parameters<typeof mapCaption>[0]
      | undefined;
    return row ? mapCaption(row) : null;
  }

  setCaptionReady(input: {
    exportId: string;
    text: string;
    provider: string;
    model: string;
    usage: TokenUsage | null;
  }): void {
    this.db
      .prepare(
        `UPDATE captions SET text = ?, status = 'ready', provider = ?, model = ?, usage_json = ?,
           error = NULL, edited = 0, updated_at = ? WHERE export_id = ?`,
      )
      .run(
        input.text,
        input.provider,
        input.model,
        input.usage ? JSON.stringify(input.usage) : null,
        now(),
        input.exportId,
      );
  }

  setCaptionError(exportId: string, error: string): void {
    this.db
      .prepare(`UPDATE captions SET status = 'error', error = ?, updated_at = ? WHERE export_id = ?`)
      .run(error, now(), exportId);
  }

  editCaption(exportId: string, text: string): Caption {
    const trimmed = text.trim();
    if (!trimmed) throw new Error('文案不能为空');
    this.db
      .prepare(`UPDATE captions SET text = ?, edited = 1, updated_at = ? WHERE export_id = ?`)
      .run(trimmed, now(), exportId);
    return this.getCaption(exportId)!;
  }
}
