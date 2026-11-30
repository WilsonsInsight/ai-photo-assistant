import fs from 'node:fs';
import path from 'node:path';

export function ensureDir(dir: string): string {
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function sanitizeFilename(name: string, fallback = 'photo'): string {
  const cleaned = name
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_')
    .replace(/\s+/g, ' ')
    .replace(/^\.+/, '')
    .trim()
    .slice(0, 120);
  return cleaned || fallback;
}

/** Returns a path that does not exist yet: name.ext, name-1.ext, name-2.ext ... */
export function uniquePath(dir: string, baseName: string, ext: string): string {
  const safeBase = sanitizeFilename(baseName);
  const cleanExt = ext.startsWith('.') ? ext : `.${ext}`;
  let candidate = path.join(dir, `${safeBase}${cleanExt}`);
  let index = 1;
  while (fs.existsSync(candidate)) {
    candidate = path.join(dir, `${safeBase}-${index}${cleanExt}`);
    index += 1;
    if (index > 10_000) throw new Error('无法生成不重名的输出文件名');
  }
  return candidate;
}

/** Writes through a sibling temp file, flushes, then atomically renames. */
export async function atomicWrite(filePath: string, data: Buffer | string): Promise<void> {
  const dir = path.dirname(filePath);
  ensureDir(dir);
  const temp = path.join(dir, `.${path.basename(filePath)}.${process.pid}.${Date.now()}.tmp`);
  const handle = await fs.promises.open(temp, 'w');
  try {
    await handle.writeFile(data);
    await handle.sync();
  } finally {
    await handle.close();
  }
  try {
    await fs.promises.rename(temp, filePath);
  } catch (error) {
    await fs.promises.rm(temp, { force: true });
    throw error;
  }
}

export async function pathExists(filePath: string): Promise<boolean> {
  try {
    await fs.promises.access(filePath);
    return true;
  } catch {
    return false;
  }
}

export function pathExistsSync(filePath: string): boolean {
  try {
    fs.accessSync(filePath);
    return true;
  } catch {
    return false;
  }
}

export function isSubPath(parent: string, candidate: string): boolean {
  const relative = path.relative(path.resolve(parent), path.resolve(candidate));
  return relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative);
}
