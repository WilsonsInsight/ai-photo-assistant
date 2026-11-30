import path from 'node:path';
import os from 'node:os';

const root = process.env.AIPA_APP_ROOT ? path.resolve(process.env.AIPA_APP_ROOT) : process.cwd();
export const APP_ROOT = root;
export const DATA_DIR = process.env.DATA_DIR
  ? path.resolve(process.env.DATA_DIR)
  : path.join(root, 'data');

export const DB_PATH = path.join(DATA_DIR, 'library.db');
export const THUMBS_DIR = path.join(DATA_DIR, 'thumbs');
export const PREVIEWS_DIR = path.join(DATA_DIR, 'previews');
export const TEMP_DIR = path.join(DATA_DIR, 'tmp');
export const SECRET_KEY_FILE = path.join(DATA_DIR, '.secret.key');

export const HOST = process.env.HOST || '127.0.0.1';
export const PORT = Number(process.env.PORT || 4173);
export const WORKER_COUNT = Math.max(
  1,
  Math.min(Number(process.env.IMAGE_WORKERS || Math.max(2, Math.min(4, os.cpus().length - 1))), 8),
);
export const IMAGE_WORKER_PATH =
  process.env.IMAGE_WORKER_PATH || path.join(root, 'dist', 'imageWorker.js');
export const SUPPORTED_EXTENSIONS: Record<string, true> = {
  '.jpg': true,
  '.jpeg': true,
  '.png': true,
  '.webp': true,
  '.tif': true,
  '.tiff': true,
};
export const RAW_EXTENSIONS: Record<string, true> = {
  '.cr2': true,
  '.cr3': true,
  '.crw': true,
  '.nef': true,
  '.nrw': true,
  '.arw': true,
  '.srf': true,
  '.sr2': true,
  '.arq': true,
  '.dng': true,
  '.raf': true,
  '.orf': true,
  '.ori': true,
  '.rw2': true,
  '.rwl': true,
  '.pef': true,
  '.srw': true,
  '.raw': true,
  '.3fr': true,
  '.fff': true,
  '.erf': true,
  '.kdc': true,
  '.dcr': true,
  '.dcs': true,
  '.mrw': true,
  '.mos': true,
  '.iiq': true,
  '.mef': true,
  '.x3f': true,
  '.ari': true,
};

export const MAX_UPLOAD_EDGE = 1560;
export const THUMB_EDGE = 520;
export const PREVIEW_EDGE = 1400;
export const AI_MAX_IMAGE_BYTES = 8 * 1024 * 1024;
