import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { MIGRATIONS, openDatabase } from '../src/db/database';

describe('node:sqlite compatibility (Electron runtime)', () => {
  it('runs migrations, transactions and parameterized statements', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aipa-node-sqlite-'));
    const previous = process.env.AIPA_SQLITE;
    process.env.AIPA_SQLITE = 'node';
    try {
      const db = openDatabase(path.join(dir, 'library.db'), dir);
      const version = db.pragma('user_version', { simple: true });
      expect(Number(version)).toBe(MIGRATIONS[MIGRATIONS.length - 1].version);
      const info = db
        .prepare(
          `INSERT INTO settings (key, value_json, updated_at) VALUES (?, ?, ?)`,
        )
        .run('probe', '{"ok":true}', new Date().toISOString());
      expect(Number(info.lastInsertRowid)).toBeGreaterThan(0);
      const row = db.prepare('SELECT value_json FROM settings WHERE key = ?').get('probe') as {
        value_json: string;
      };
      expect(JSON.parse(row.value_json)).toEqual({ ok: true });
      const tx = db.transaction(() => {
        db.prepare('UPDATE settings SET value_json = ? WHERE key = ?').run('{"ok":false}', 'probe');
      });
      tx();
      const updated = db.prepare('SELECT value_json FROM settings WHERE key = ?').get('probe') as {
        value_json: string;
      };
      expect(JSON.parse(updated.value_json)).toEqual({ ok: false });
      db.close();
    } finally {
      if (previous === undefined) delete process.env.AIPA_SQLITE;
      else process.env.AIPA_SQLITE = previous;
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
