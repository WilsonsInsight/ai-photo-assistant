import type Database from 'better-sqlite3';
import { now } from '../db/database';
import type { Tag } from '../domain/types';

export function normalizeTag(name: string): string {
  return name.trim().replace(/\s+/g, ' ').toLowerCase();
}

export function cleanTagName(name: string): string {
  const cleaned = name.trim().replace(/\s+/g, ' ');
  if (!cleaned) throw new Error('标签不能为空');
  if (cleaned.length > 40) throw new Error('标签长度不能超过 40 个字符');
  return cleaned;
}

export class TagRepository {
  constructor(private readonly db: Database.Database) {}

  list(photoId: string): Tag[] {
    const rows = this.db
      .prepare('SELECT * FROM tags WHERE photo_id = ? ORDER BY source DESC, id ASC')
      .all(photoId) as Array<{
      id: number;
      photo_id: string;
      name: string;
      source: 'ai' | 'manual';
      created_at: string;
    }>;
    return rows.map((row) => ({
      id: row.id,
      photoId: row.photo_id,
      name: row.name,
      source: row.source,
      createdAt: row.created_at,
    }));
  }

  /** Merge-only insert. AI can never overwrite or delete a manual tag. */
  add(photoId: string, name: string, source: 'ai' | 'manual'): { tag: Tag; created: boolean } {
    const clean = cleanTagName(name);
    const normalized = normalizeTag(clean);
    const existing = this.db
      .prepare('SELECT * FROM tags WHERE photo_id = ? AND normalized = ?')
      .get(photoId, normalized) as
      | { id: number; photo_id: string; name: string; source: 'ai' | 'manual'; created_at: string }
      | undefined;
    if (existing) {
      if (source === 'manual' && existing.source === 'ai') {
        this.db
          .prepare('UPDATE tags SET source = ?, name = ? WHERE id = ?')
          .run('manual', clean, existing.id);
        return {
          tag: {
            id: existing.id,
            photoId,
            name: clean,
            source: 'manual',
            createdAt: existing.created_at,
          },
          created: false,
        };
      }
      return {
        tag: {
          id: existing.id,
          photoId,
          name: existing.name,
          source: existing.source,
          createdAt: existing.created_at,
        },
        created: false,
      };
    }
    const createdAt = now();
    const info = this.db
      .prepare(
        `INSERT INTO tags (photo_id, name, normalized, source, created_at) VALUES (?, ?, ?, ?, ?)`,
      )
      .run(photoId, clean, normalized, source, createdAt);
    return {
      tag: {
        id: Number(info.lastInsertRowid),
        photoId,
        name: clean,
        source,
        createdAt,
      },
      created: true,
    };
  }

  rename(tagId: number, name: string): Tag {
    const clean = cleanTagName(name);
    const normalized = normalizeTag(clean);
    const row = this.db.prepare('SELECT * FROM tags WHERE id = ?').get(tagId) as
      | { id: number; photo_id: string; name: string; source: 'ai' | 'manual'; created_at: string }
      | undefined;
    if (!row) throw new Error('标签不存在');
    const conflict = this.db
      .prepare('SELECT id FROM tags WHERE photo_id = ? AND normalized = ? AND id != ?')
      .get(row.photo_id, normalized, tagId);
    if (conflict) throw new Error('该照片已存在同名标签');
    this.db
      .prepare('UPDATE tags SET name = ?, normalized = ?, source = ? WHERE id = ?')
      .run(clean, normalized, 'manual', tagId);
    return {
      id: row.id,
      photoId: row.photo_id,
      name: clean,
      source: 'manual',
      createdAt: row.created_at,
    };
  }

  delete(tagId: number): void {
    this.db.prepare('DELETE FROM tags WHERE id = ?').run(tagId);
  }
}
