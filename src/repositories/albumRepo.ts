import type Database from 'better-sqlite3';
import crypto from 'node:crypto';
import { now } from '../db/database';
import type { Album } from '../domain/types';

const ALBUM_SELECT = `
  SELECT a.id, a.name, a.created_at, a.updated_at,
    (SELECT COUNT(*) FROM album_photos ap WHERE ap.album_id = a.id) AS photo_count,
    (SELECT ap.photo_id FROM album_photos ap WHERE ap.album_id = a.id
      ORDER BY ap.added_at ASC, ap.photo_id ASC LIMIT 1) AS cover_photo_id
  FROM albums a
`;

interface AlbumRow {
  id: string;
  name: string;
  created_at: string;
  updated_at: string;
  photo_count: number;
  cover_photo_id: string | null;
}

function mapAlbum(row: AlbumRow): Album {
  return {
    id: row.id,
    name: row.name,
    photoCount: row.photo_count,
    coverPhotoId: row.cover_photo_id,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function cleanAlbumName(name: string): string {
  const cleaned = name.trim().replace(/\s+/g, ' ');
  if (!cleaned) throw new Error('相册名称不能为空');
  if (cleaned.length > 60) throw new Error('相册名称不能超过 60 个字符');
  return cleaned;
}

export class AlbumRepository {
  constructor(private readonly db: Database.Database) {}

  list(): Album[] {
    const rows = this.db.prepare(`${ALBUM_SELECT} ORDER BY a.created_at ASC, a.name ASC`).all() as AlbumRow[];
    return rows.map(mapAlbum);
  }

  get(id: string): Album | null {
    const row = this.db.prepare(`${ALBUM_SELECT} WHERE a.id = ?`).get(id) as AlbumRow | undefined;
    return row ? mapAlbum(row) : null;
  }

  create(name: string): Album {
    const id = crypto.randomUUID();
    const timestamp = now();
    this.db
      .prepare('INSERT INTO albums (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)')
      .run(id, cleanAlbumName(name), timestamp, timestamp);
    return this.get(id)!;
  }

  rename(id: string, name: string): Album {
    const result = this.db
      .prepare('UPDATE albums SET name = ?, updated_at = ? WHERE id = ?')
      .run(cleanAlbumName(name), now(), id);
    if (Number(result.changes) === 0) throw new Error('相册不存在');
    return this.get(id)!;
  }

  delete(id: string): void {
    this.db.prepare('DELETE FROM albums WHERE id = ?').run(id);
  }

  addPhotos(albumId: string, photoIds: string[]): number {
    if (!this.get(albumId)) throw new Error('相册不存在');
    const ids = [...new Set(photoIds)];
    const insert = this.db.prepare(
      'INSERT OR IGNORE INTO album_photos (album_id, photo_id, added_at) VALUES (?, ?, ?)',
    );
    let added = 0;
    this.db.transaction(() => {
      for (const photoId of ids) {
        added += Number(insert.run(albumId, photoId, now()).changes);
      }
      if (added > 0) {
        this.db.prepare('UPDATE albums SET updated_at = ? WHERE id = ?').run(now(), albumId);
      }
    })();
    return added;
  }

  removePhotos(albumId: string, photoIds: string[]): number {
    if (!this.get(albumId)) throw new Error('相册不存在');
    const del = this.db.prepare('DELETE FROM album_photos WHERE album_id = ? AND photo_id = ?');
    let removed = 0;
    this.db.transaction(() => {
      for (const photoId of new Set(photoIds)) {
        removed += Number(del.run(albumId, photoId).changes);
      }
      if (removed > 0) {
        this.db.prepare('UPDATE albums SET updated_at = ? WHERE id = ?').run(now(), albumId);
      }
    })();
    return removed;
  }
}
