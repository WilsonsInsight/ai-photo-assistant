import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createFixtures, removeFixtures, type Fixtures } from './helpers/fixtures';
import { del, jsonFetch, post, startTestApp, type TestApp } from './helpers/app';
import type { Album, PhotoListResult } from '../src/domain/types';

let fixtures: Fixtures;
const apps: TestApp[] = [];

beforeAll(async () => {
  fixtures = await createFixtures();
});

afterEach(async () => {
  while (apps.length) await apps.pop()!.close();
});

afterAll(() => removeFixtures(fixtures));

describe('albums', () => {
  it('groups photos, filters the library, survives restart, and never deletes photos', async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aipa-albums-'));
    const app = await startTestApp({ dataDir });
    apps.push(app);
    const report = await app.ctx.imports.importDirectory({ directory: fixtures.dir });
    expect(report.photos.length).toBeGreaterThanOrEqual(3);
    const ids = report.photos.slice(0, 3);

    const created = await post<Album>(app.base, '/api/albums', { name: '秋日选片' });
    expect(created.status).toBe(201);
    expect(created.body.photoCount).toBe(0);
    const albumId = created.body.id;

    const added = await post<{ added: number; album: Album }>(app.base, `/api/albums/${albumId}/photos`, {
      photoIds: ids.slice(0, 2),
    });
    expect(added.status).toBe(200);
    expect(added.body.added).toBe(2);
    expect(added.body.album.photoCount).toBe(2);
    expect(added.body.album.coverPhotoId).toBeTruthy();

    const duplicate = await post<{ added: number }>(app.base, `/api/albums/${albumId}/photos`, {
      photoIds: ids.slice(0, 2),
    });
    expect(duplicate.body.added).toBe(0);

    const list = await jsonFetch<PhotoListResult>(
      app.base,
      `/api/photos?albumId=${albumId}&sort=name&limit=100`,
    );
    expect(list.status).toBe(200);
    expect(list.body.total).toBe(2);
    expect(list.body.items.map((photo) => photo.id).sort()).toEqual(ids.slice(0, 2).sort());

    const albums = await jsonFetch<{ items: Album[] }>(app.base, '/api/albums');
    expect(albums.body.items).toHaveLength(1);
    expect(albums.body.items[0].name).toBe('秋日选片');
    expect(albums.body.items[0].photoCount).toBe(2);

    const removed = await post<{ removed: number }>(
      app.base,
      `/api/albums/${albumId}/photos/remove`,
      { photoIds: [ids[0]] },
    );
    expect(removed.body.removed).toBe(1);
    const afterRemove = await jsonFetch<PhotoListResult>(
      app.base,
      `/api/photos?albumId=${albumId}&limit=100`,
    );
    expect(afterRemove.body.total).toBe(1);

    await app.close();
    apps.splice(apps.indexOf(app), 1);

    const reopened = await startTestApp({ dataDir });
    apps.push(reopened);
    const persisted = await jsonFetch<{ items: Album[] }>(reopened.base, '/api/albums');
    expect(persisted.body.items[0].photoCount).toBe(1);
    const persistedPhotos = await jsonFetch<PhotoListResult>(
      reopened.base,
      `/api/photos?albumId=${albumId}&limit=100`,
    );
    expect(persistedPhotos.body.total).toBe(1);

    const deleted = await del(reopened.base, `/api/albums/${albumId}`);
    expect(deleted.status).toBe(200);
    const noAlbums = await jsonFetch<{ items: Album[] }>(reopened.base, '/api/albums');
    expect(noAlbums.body.items).toHaveLength(0);
    const allPhotos = await jsonFetch<PhotoListResult>(reopened.base, '/api/photos?limit=100');
    expect(allPhotos.body.total).toBe(report.photos.length);
    for (const id of ids) {
      expect(allPhotos.body.items.some((photo) => photo.id === id)).toBe(true);
    }

    await reopened.close();
    apps.splice(apps.indexOf(reopened), 1);
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  it('rejects empty names and unknown albums', async () => {
    const app = await startTestApp();
    apps.push(app);
    const empty = await post(app.base, '/api/albums', { name: '   ' });
    expect(empty.status).toBe(400);
    const missing = await post(app.base, '/api/albums/not-found/photos', { photoIds: ['x'] });
    expect(missing.status).toBe(404);
  });
});
