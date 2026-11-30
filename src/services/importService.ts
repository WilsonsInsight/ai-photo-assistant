import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import type { Metadata } from 'sharp';
import { RAW_EXTENSIONS, SUPPORTED_EXTENSIONS, THUMB_EDGE, THUMBS_DIR } from '../config';
import { now } from '../db/database';
import { applyOrientation, makeRawThumbnailBuffer, readRawMetadata } from '../image/rawDecode';
import type { PhotoRepository } from '../repositories/photoRepo';
import { sha256File } from '../util/hash';
import { ensureDir } from '../util/fs';
import { thumbnailPath } from '../util/thumbs';

export interface ImportReport {
  directory: string;
  scanned: number;
  imported: number;
  updated: number;
  skippedUnsupported: Array<{ file: string; reason: string }>;
  failed: Array<{ file: string; error: string }>;
  photos: string[];
}

interface ScannedFile {
  filePath: string;
  ext: string;
}

async function walk(dir: string, recursive: boolean, out: ScannedFile[]): Promise<void> {
  const entries = await fs.promises.readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue;
    const full = path.join(dir, entry.name);
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) {
      if (recursive) await walk(full, true, out);
      continue;
    }
    if (!entry.isFile()) continue;
    out.push({ filePath: full, ext: path.extname(entry.name).toLowerCase() });
  }
}

function orientedSize(metadata: Metadata): { width: number | null; height: number | null } {
  const width = metadata.width ?? null;
  const height = metadata.height ?? null;
  if (!width || !height) return { width, height };
  const orientation = metadata.orientation ?? 1;
  return orientation >= 5 && orientation <= 8
    ? { width: height, height: width }
    : { width, height };
}

export async function makeThumbnail(
  inputPath: string,
  photoId: string,
  thumbsDir: string,
  force = false,
): Promise<void> {
  ensureDir(thumbsDir);
  const target = thumbnailPath(thumbsDir, photoId);
  if (!force && fs.existsSync(target)) return;
  const temp = `${target}.${process.pid}.${Date.now()}.tmp`;
  await sharp(inputPath, { failOn: 'none', limitInputPixels: 500_000_000 })
    .rotate()
    .flatten({ background: '#ffffff' })
    .resize({ width: THUMB_EDGE, height: THUMB_EDGE, fit: 'inside', withoutEnlargement: true })
    .webp({ quality: 78 })
    .toFile(temp);
  await fs.promises.rename(temp, target);
}

export async function makeRawThumbnail(
  inputPath: string,
  photoId: string,
  thumbsDir: string,
  force = false,
  orientation = 1,
): Promise<void> {
  ensureDir(thumbsDir);
  const target = thumbnailPath(thumbsDir, photoId);
  if (!force && fs.existsSync(target)) return;
  const preview = await makeRawThumbnailBuffer(inputPath, orientation);
  if (!preview) throw new Error('RAW 缩略图生成失败：无法读取嵌入预览或解码传感器数据');
  const temp = `${target}.${process.pid}.${Date.now()}.tmp`;
  await sharp(preview.data)
    .rotate()
    .resize({ width: THUMB_EDGE, height: THUMB_EDGE, fit: 'inside', withoutEnlargement: true })
    .webp({ quality: 78 })
    .toFile(temp);
  await fs.promises.rename(temp, target);
}

export async function migrateLegacyThumbnail(
  legacyPath: string,
  targetPath: string,
  orientation: number,
): Promise<boolean> {
  if (!fs.existsSync(legacyPath)) return false;
  ensureDir(path.dirname(targetPath));
  try {
    const metadata = await sharp(legacyPath).metadata();
    const landscape = (metadata.width ?? 0) > (metadata.height ?? 0);
    const shouldRotate = orientation >= 5 && orientation <= 8 && landscape;
    if (!shouldRotate) {
      await fs.promises.copyFile(legacyPath, targetPath);
      return true;
    }
    const temp = `${targetPath}.${process.pid}.${Date.now()}.tmp`;
    await applyOrientation(sharp(legacyPath), orientation)
      .resize({ width: THUMB_EDGE, height: THUMB_EDGE, fit: 'inside', withoutEnlargement: true })
      .webp({ quality: 78 })
      .toFile(temp);
    await fs.promises.rename(temp, targetPath);
    return true;
  } catch {
    return false;
  }
}

export class ImportService {
  constructor(
    private readonly photos: PhotoRepository,
    private readonly thumbsDir = THUMBS_DIR,
  ) {}

  async importDirectory(input: {
    directory: string;
    recursive?: boolean;
    onProgress?: (done: number, total: number) => void;
  }): Promise<ImportReport> {
    const directory = path.resolve(input.directory);
    const stat = await fs.promises.stat(directory).catch(() => null);
    if (!stat || !stat.isDirectory()) throw new Error(`目录不存在: ${directory}`);
    const report: ImportReport = {
      directory,
      scanned: 0,
      imported: 0,
      updated: 0,
      skippedUnsupported: [],
      failed: [],
      photos: [],
    };
    const files: ScannedFile[] = [];
    await walk(directory, input.recursive !== false, files);
    report.scanned = files.length;
    let done = 0;
    for (const file of files) {
      done += 1;
      input.onProgress?.(done, files.length);
      if (!SUPPORTED_EXTENSIONS[file.ext] && !RAW_EXTENSIONS[file.ext]) {
        report.skippedUnsupported.push({
          file: file.filePath,
          reason: `不支持的格式 ${file.ext || '(无扩展名)'}`,
        });
        continue;
      }
      const isRaw = Boolean(RAW_EXTENSIONS[file.ext]);
      let importedId: string | null = null;
      let createdNew = false;
      try {
        const contentHash = await sha256File(file.filePath);
        const fileStat = await fs.promises.stat(file.filePath);
        let width: number | null;
        let height: number | null;
        let orientation = 1;
        let cameraMake: string | null = null;
        let cameraModel: string | null = null;
        if (isRaw) {
          const metadata = await readRawMetadata(file.filePath);
          width = metadata.width;
          height = metadata.height;
          orientation = metadata.orientation;
          cameraMake = metadata.cameraMake;
          cameraModel = metadata.cameraModel;
        } else {
          const metadata = await sharp(file.filePath, {
            failOn: 'none',
            limitInputPixels: 500_000_000,
          }).metadata();
          if (!metadata.width || !metadata.height) throw new Error('无法读取图片尺寸');
          const size = orientedSize(metadata);
          width = size.width;
          height = size.height;
          orientation = metadata.orientation ?? 1;
        }
        const result = this.photos.importOrUpdate({
          path: path.resolve(file.filePath),
          filename: path.basename(file.filePath),
          ext: file.ext,
          contentHash,
          fileSize: fileStat.size,
          width,
          height,
          orientation,
          cameraMake,
          cameraModel,
          importedAt: now(),
        });
        importedId = result.id;
        createdNew = result.isNew;
        const forceThumb = result.isNew || result.hashChanged;
        if (isRaw) await makeRawThumbnail(file.filePath, result.id, this.thumbsDir, forceThumb, orientation);
        else await makeThumbnail(file.filePath, result.id, this.thumbsDir, forceThumb);
        report.photos.push(result.id);
        if (result.isNew) report.imported += 1;
        else report.updated += 1;
      } catch (error) {
        if (importedId && createdNew) {
          this.photos.delete(importedId);
          await fs.promises.rm(thumbnailPath(this.thumbsDir, importedId), { force: true });
        }
        report.failed.push({
          file: file.filePath,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
    this.photos.rescanMissing();
    return report;
  }
}
