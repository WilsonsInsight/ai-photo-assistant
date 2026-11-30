import path from 'node:path';

/**
 * Bump when thumbnail generation changes in a way old files cannot be detected from content.
 * Version 2 applies the resolved RAW orientation to embedded camera previews.
 */
export const THUMBNAIL_VERSION = 2;

export function thumbnailPath(thumbsDir: string, photoId: string): string {
  return path.join(thumbsDir, `${photoId}.v${THUMBNAIL_VERSION}.webp`);
}
