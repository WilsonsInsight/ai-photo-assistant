import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';

export interface Fixtures {
  dir: string;
  sharp: string;
  blurred: string;
  overexposed: string;
  portrait: string;
  orientation6: string;
  cropSource: string;
  cropOriented: string;
  corrupt: string;
}

function patternBuffer(width: number, height: number): Buffer {
  const buffer = Buffer.alloc(width * height * 3);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const i = (y * width + x) * 3;
      const base = 40 + 120 * (x / width) + 38 * Math.sin(y / 14);
      let r = base;
      let g = base;
      let b = base;
      if ((Math.floor(x / 32) + Math.floor(y / 32)) % 2 === 0) {
        r += 18;
        g += 9;
      }
      if (Math.abs(x - width * 0.7) < width * 0.12 && Math.abs(y - height * 0.4) < height * 0.18) {
        r = 210;
        g = 120;
        b = 70;
      }
      if (Math.abs(x - width * 0.3) < width * 0.08 && Math.abs(y - height * 0.7) < height * 0.12) {
        r = 60;
        g = 150;
        b = 200;
      }
      const noise = ((Math.sin(x * 12.9898 + y * 78.233) * 43758.5453) % 1) * 28;
      buffer[i] = Math.max(0, Math.min(255, r + noise));
      buffer[i + 1] = Math.max(0, Math.min(255, g + noise * 0.7));
      buffer[i + 2] = Math.max(0, Math.min(255, b + noise * 0.4));
    }
  }
  return buffer;
}

async function solidHalves(
  width: number,
  height: number,
  left: { r: number; g: number; b: number },
  right: { r: number; g: number; b: number },
): Promise<Buffer> {
  const buffer = Buffer.alloc(width * height * 3);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const color = x < width / 2 ? left : right;
      const i = (y * width + x) * 3;
      buffer[i] = color.r;
      buffer[i + 1] = color.g;
      buffer[i + 2] = color.b;
    }
  }
  return sharp(buffer, { raw: { width, height, channels: 3 } }).jpeg({ quality: 100 }).toBuffer();
}

export async function createFixtures(): Promise<Fixtures> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aipa-fixtures-'));
  const width = 1200;
  const height = 800;
  const base = await sharp(patternBuffer(width, height), {
    raw: { width, height, channels: 3 },
  })
    .jpeg({ quality: 95 })
    .toBuffer();
  const sharpPath = path.join(dir, 'sharp.jpg');
  const blurredPath = path.join(dir, 'blurred.jpg');
  const overexposedPath = path.join(dir, 'overexposed.jpg');
  const portraitPath = path.join(dir, 'portrait.jpg');
  const orientationPath = path.join(dir, 'orientation6.jpg');
  const cropPath = path.join(dir, 'crop-source.jpg');
  const cropOrientedPath = path.join(dir, 'crop-orientation6.jpg');
  const corruptPath = path.join(dir, 'corrupt.jpg');
  fs.writeFileSync(sharpPath, base);
  fs.writeFileSync(blurredPath, await sharp(base).blur(5).jpeg({ quality: 95 }).toBuffer());
  fs.writeFileSync(overexposedPath, await sharp(base).linear(3, 30).jpeg({ quality: 95 }).toBuffer());
  fs.writeFileSync(
    portraitPath,
    await sharp(base).resize(600, 900, { fit: 'cover', position: 'centre' }).jpeg({ quality: 95 }).toBuffer(),
  );
  fs.writeFileSync(
    orientationPath,
    await sharp(base).withMetadata({ orientation: 6 }).jpeg({ quality: 95 }).toBuffer(),
  );
  fs.writeFileSync(cropPath, await solidHalves(width, height, { r: 220, g: 30, b: 30 }, { r: 30, g: 40, b: 220 }));
  fs.writeFileSync(
    cropOrientedPath,
    await sharp(await solidHalves(width, height, { r: 220, g: 30, b: 30 }, { r: 30, g: 40, b: 220 }))
      .withMetadata({ orientation: 6 })
      .jpeg({ quality: 100 })
      .toBuffer(),
  );
  fs.writeFileSync(corruptPath, Buffer.from('this is not an image'));
  return {
    dir,
    sharp: sharpPath,
    blurred: blurredPath,
    overexposed: overexposedPath,
    portrait: portraitPath,
    orientation6: orientationPath,
    cropSource: cropPath,
    cropOriented: cropOrientedPath,
    corrupt: corruptPath,
  };
}

export function removeFixtures(fixtures: Fixtures): void {
  fs.rmSync(fixtures.dir, { recursive: true, force: true });
}
