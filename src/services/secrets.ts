import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type Database from 'better-sqlite3';
import { SECRET_KEY_FILE } from '../config';
import { now } from '../db/database';

const execFileAsync = promisify(execFile);

function powershellProtect(plain: string): Promise<string> {
  const { promise, resolve, reject } = Promise.withResolvers<string>();
  const encoded = Buffer.from(plain, 'utf8').toString('base64');
  const script = [
    'Add-Type -AssemblyName System.Security',
    '$b=[Convert]::FromBase64String($env:AIPA_SECRET_B64)',
    "$p=[Security.Cryptography.ProtectedData]::Protect($b,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser)",
    '[Convert]::ToBase64String($p)',
  ].join('; ');
  execFile(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-Command', script],
    { env: { ...process.env, AIPA_SECRET_B64: encoded }, timeout: 15_000, windowsHide: true },
    (error, stdout, stderr) => {
      if (error) reject(new Error(`DPAPI 加密失败: ${stderr || error.message}`));
      else resolve(stdout.trim());
    },
  );
  return promise;
}

function powershellUnprotect(encoded: string): Promise<string> {
  const { promise, resolve, reject } = Promise.withResolvers<string>();
  const script = [
    'Add-Type -AssemblyName System.Security',
    '$b=[Convert]::FromBase64String($env:AIPA_SECRET_ENC)',
    "$p=[Security.Cryptography.ProtectedData]::Unprotect($b,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser)",
    '[Convert]::ToBase64String($p)',
  ].join('; ');
  execFile(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-Command', script],
    { env: { ...process.env, AIPA_SECRET_ENC: encoded }, timeout: 15_000, windowsHide: true },
    (error, stdout, stderr) => {
      if (error) reject(new Error(`DPAPI 解密失败: ${stderr || error.message}`));
      else resolve(Buffer.from(stdout.trim(), 'base64').toString('utf8'));
    },
  );
  return promise;
}

function loadOrCreateKey(keyFile: string): Buffer {
  fs.mkdirSync(path.dirname(keyFile), { recursive: true });
  if (fs.existsSync(keyFile)) {
    return Buffer.from(fs.readFileSync(keyFile, 'utf8').trim(), 'base64');
  }
  const key = crypto.randomBytes(32);
  fs.writeFileSync(keyFile, key.toString('base64'), { mode: 0o600 });
  try {
    fs.chmodSync(keyFile, 0o600);
  } catch {
    // Windows ACLs are not changed by chmod; the key still lives inside the app data dir.
  }
  return key;
}

function aesEncrypt(plain: string, keyFile: string): string {
  const key = loadOrCreateKey(keyFile);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const ciphertext = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([iv, tag, ciphertext]).toString('base64');
}

function aesDecrypt(payload: string, keyFile: string): string {
  const key = loadOrCreateKey(keyFile);
  const raw = Buffer.from(payload, 'base64');
  const iv = raw.subarray(0, 12);
  const tag = raw.subarray(12, 28);
  const ciphertext = raw.subarray(28);
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
}

export class SecretStore {
  private cache = new Map<string, string>();
  private readonly keyFile: string;
  private readonly preferDpapi: boolean;

  constructor(
    private readonly db: Database.Database,
    options: { keyFile?: string; preferDpapi?: boolean } = {},
  ) {
    this.keyFile = options.keyFile || SECRET_KEY_FILE;
    this.preferDpapi =
      options.preferDpapi ?? (process.platform === 'win32' && process.env.AIPA_FORCE_FILE_SECRETS !== '1');
  }

  has(name: string): boolean {
    const row = this.db.prepare('SELECT 1 AS ok FROM secrets WHERE key = ?').get(name) as
      | { ok: number }
      | undefined;
    return Boolean(row);
  }

  async get(name: string): Promise<string | null> {
    const cached = this.cache.get(name);
    if (cached !== undefined) return cached;
    const row = this.db
      .prepare('SELECT value_encrypted, scheme FROM secrets WHERE key = ?')
      .get(name) as { value_encrypted: string; scheme: string } | undefined;
    if (!row) return null;
    let plain: string;
    if (row.scheme === 'dpapi') {
      plain = await powershellUnprotect(row.value_encrypted);
    } else {
      plain = aesDecrypt(row.value_encrypted, this.keyFile);
    }
    this.cache.set(name, plain);
    return plain;
  }

  async set(name: string, plain: string): Promise<void> {
    let scheme = 'aes-256-gcm';
    let encrypted: string;
    if (this.preferDpapi) {
      try {
        encrypted = await powershellProtect(plain);
        scheme = 'dpapi';
      } catch {
        encrypted = aesEncrypt(plain, this.keyFile);
      }
    } else {
      encrypted = aesEncrypt(plain, this.keyFile);
    }
    this.db
      .prepare(
        `INSERT INTO secrets (key, value_encrypted, scheme, updated_at) VALUES (?, ?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value_encrypted = excluded.value_encrypted,
           scheme = excluded.scheme, updated_at = excluded.updated_at`,
      )
      .run(name, encrypted, scheme, now());
    this.cache.set(name, plain);
  }

  delete(name: string): void {
    this.db.prepare('DELETE FROM secrets WHERE key = ?').run(name);
    this.cache.delete(name);
  }

  clearCache(): void {
    this.cache.clear();
  }
}

export function providerSecretName(provider: string): string {
  return `provider:${provider}:apiKey`;
}
