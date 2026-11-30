import type {
  LocalScoreCheck,
  LocalScoreDetails,
  LocalScoreThresholds,
} from '../domain/types';
import { LOCAL_ALGORITHM_VERSION } from '../domain/types';

export interface LocalScoreResult {
  score: number;
  details: LocalScoreDetails;
}

function round(value: number, digits: number): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

/**
 * Pure technical-quality scorer. It only reads decoded RGB pixels and never performs I/O,
 * so the caller can prove that no network request happens during local scoring.
 *
 * Sharpness is measured at a normalized maximum edge (thresholds.analysisMaxEdge) so a
 * 6000px and a 1200px photo are compared on the same pixel density.
 */
export function scorePixels(
  data: Buffer,
  width: number,
  height: number,
  thresholds: LocalScoreThresholds,
  thresholdHash: string,
): LocalScoreResult {
  const pixels = width * height;
  if (pixels === 0) throw new Error('图片没有可分析的像素');
  const gray = new Float32Array(pixels);
  let meanR = 0;
  let meanG = 0;
  let meanB = 0;
  const histogram = new Uint32Array(256);
  let sumLuma = 0;
  let sumSq = 0;

  for (let i = 0, p = 0; i < pixels; i += 1, p += 3) {
    const r = data[p];
    const g = data[p + 1];
    const b = data[p + 2];
    meanR += r;
    meanG += g;
    meanB += b;
    const luma = r * 0.2126 + g * 0.7152 + b * 0.0722;
    gray[i] = luma;
    histogram[Math.min(255, Math.max(0, luma | 0))] += 1;
    sumLuma += luma;
    sumSq += luma * luma;
  }

  const meanLuma = sumLuma / pixels / 255;
  const variance = Math.max(0, sumSq / pixels - (sumLuma / pixels) ** 2);
  const contrast = Math.sqrt(variance) / 255;

  let laplacianSum = 0;
  let laplacianSq = 0;
  let laplacianCount = 0;
  let edgeCount = 0;
  for (let y = 1; y < height - 1; y += 1) {
    const row = y * width;
    for (let x = 1; x < width - 1; x += 1) {
      const idx = row + x;
      const center = gray[idx];
      const lap = 4 * center - gray[idx - 1] - gray[idx + 1] - gray[idx - width] - gray[idx + width];
      laplacianSum += lap;
      laplacianSq += lap * lap;
      laplacianCount += 1;

      const gx =
        -gray[idx - width - 1] -
        2 * gray[idx - 1] -
        gray[idx + width - 1] +
        gray[idx - width + 1] +
        2 * gray[idx + 1] +
        gray[idx + width + 1];
      const gy =
        -gray[idx - width - 1] -
        2 * gray[idx - width] -
        gray[idx - width + 1] +
        gray[idx + width - 1] +
        2 * gray[idx + width] +
        gray[idx + width + 1];
      if (Math.hypot(gx, gy) > 36) edgeCount += 1;
    }
  }
  const laplacianMean = laplacianCount ? laplacianSum / laplacianCount : 0;
  const laplacianVariance = laplacianCount
    ? Math.max(0, laplacianSq / laplacianCount - laplacianMean * laplacianMean)
    : 0;
  const edgeDensity = laplacianCount ? edgeCount / laplacianCount : 0;

  let highlightPixels = 0;
  let shadowPixels = 0;
  let severeHighlight = 0;
  let severeShadow = 0;
  for (let i = 0; i < 256; i += 1) {
    const count = histogram[i];
    if (i >= 249) highlightPixels += count;
    if (i <= 5) shadowPixels += count;
    if (i >= 253) severeHighlight += count;
    if (i <= 1) severeShadow += count;
  }
  const highlightClipRatio = highlightPixels / pixels;
  const shadowClipRatio = shadowPixels / pixels;
  const severeHighlightRatio = severeHighlight / pixels;
  const severeShadowRatio = severeShadow / pixels;

  let entropy = 0;
  const bins = new Uint32Array(64);
  for (let i = 0; i < 256; i += 1) bins[i >> 2] += histogram[i];
  for (let i = 0; i < 64; i += 1) {
    if (bins[i] === 0) continue;
    const p = bins[i] / pixels;
    entropy -= p * Math.log2(p);
  }

  meanR /= pixels * 255;
  meanG /= pixels * 255;
  meanB /= pixels * 255;
  const colorCast = Math.max(meanR, meanG, meanB) - Math.min(meanR, meanG, meanB);

  const checks: LocalScoreCheck[] = [];
  let deduction = 0;

  const blurThreshold = thresholds.blurVarianceMin;
  if (laplacianVariance < blurThreshold) {
    const severity = Math.min(1, 1 - laplacianVariance / Math.max(1, blurThreshold));
    const d = round(1 + severity * 3, 1);
    deduction += d;
    checks.push({
      id: 'focus',
      label: '对焦与模糊',
      metric: laplacianVariance,
      threshold: blurThreshold,
      passed: false,
      deduction: d,
      message: laplacianVariance < blurThreshold * 0.45 ? '疑似失焦或严重模糊' : '清晰度偏低，可能轻微失焦',
    });
  } else {
    checks.push({
      id: 'focus',
      label: '对焦与模糊',
      metric: laplacianVariance,
      threshold: blurThreshold,
      passed: true,
      deduction: 0,
      message: '对焦正常',
    });
  }

  if (edgeDensity < thresholds.edgeDensityMin) {
    const d = round(1 + Math.min(1, 1 - edgeDensity / Math.max(0.0001, thresholds.edgeDensityMin)), 1);
    deduction += d;
    checks.push({
      id: 'detail',
      label: '有效边缘与细节',
      metric: edgeDensity,
      threshold: thresholds.edgeDensityMin,
      passed: false,
      deduction: d,
      message: '有效边缘信息不足，细节可能被抹平',
    });
  } else {
    checks.push({
      id: 'detail',
      label: '有效边缘与细节',
      metric: edgeDensity,
      threshold: thresholds.edgeDensityMin,
      passed: true,
      deduction: 0,
      message: '细节保留良好',
    });
  }

  if (severeHighlightRatio > thresholds.severeHighlightClipMax) {
    deduction += 3;
    checks.push({
      id: 'highlight',
      label: '高光裁切',
      metric: severeHighlightRatio,
      threshold: thresholds.severeHighlightClipMax,
      passed: false,
      deduction: 3,
      message: '高光溢出严重，亮部细节丢失',
    });
  } else if (highlightClipRatio > thresholds.highlightClipMax) {
    deduction += 1.5;
    checks.push({
      id: 'highlight',
      label: '高光裁切',
      metric: highlightClipRatio,
      threshold: thresholds.highlightClipMax,
      passed: false,
      deduction: 1.5,
      message: '高光裁切偏多',
    });
  } else {
    checks.push({
      id: 'highlight',
      label: '高光裁切',
      metric: highlightClipRatio,
      threshold: thresholds.highlightClipMax,
      passed: true,
      deduction: 0,
      message: '高光控制正常',
    });
  }

  if (severeShadowRatio > thresholds.severeShadowClipMax) {
    deduction += 2.5;
    checks.push({
      id: 'shadow',
      label: '暗部裁切',
      metric: severeShadowRatio,
      threshold: thresholds.severeShadowClipMax,
      passed: false,
      deduction: 2.5,
      message: '暗部死黑严重，阴影细节丢失',
    });
  } else if (shadowClipRatio > thresholds.shadowClipMax) {
    deduction += 1.5;
    checks.push({
      id: 'shadow',
      label: '暗部裁切',
      metric: shadowClipRatio,
      threshold: thresholds.shadowClipMax,
      passed: false,
      deduction: 1.5,
      message: '暗部裁切偏多',
    });
  } else {
    checks.push({
      id: 'shadow',
      label: '暗部裁切',
      metric: shadowClipRatio,
      threshold: thresholds.shadowClipMax,
      passed: true,
      deduction: 0,
      message: '暗部控制正常',
    });
  }

  if (meanLuma > thresholds.meanLumaMax) {
    deduction += 1.5;
    checks.push({
      id: 'exposure',
      label: '曝光',
      metric: meanLuma,
      threshold: thresholds.meanLumaMax,
      passed: false,
      deduction: 1.5,
      message: '画面整体过曝',
    });
  } else if (meanLuma < thresholds.meanLumaMin) {
    deduction += 1.5;
    checks.push({
      id: 'exposure',
      label: '曝光',
      metric: meanLuma,
      threshold: thresholds.meanLumaMin,
      passed: false,
      deduction: 1.5,
      message: '画面整体欠曝',
    });
  } else {
    checks.push({
      id: 'exposure',
      label: '曝光',
      metric: meanLuma,
      threshold: thresholds.meanLumaMin,
      passed: true,
      deduction: 0,
      message: '曝光分布正常',
    });
  }

  if (contrast < thresholds.contrastMin) {
    deduction += 1;
    checks.push({
      id: 'contrast',
      label: '对比度',
      metric: contrast,
      threshold: thresholds.contrastMin,
      passed: false,
      deduction: 1,
      message: '画面对比度偏低，显得灰平',
    });
  } else {
    checks.push({
      id: 'contrast',
      label: '对比度',
      metric: contrast,
      threshold: thresholds.contrastMin,
      passed: true,
      deduction: 0,
      message: '对比度正常',
    });
  }

  if (colorCast > thresholds.colorCastMax) {
    const d = round(1 + Math.min(1, (colorCast - thresholds.colorCastMax) * 6), 1);
    deduction += d;
    checks.push({
      id: 'color',
      label: '色偏',
      metric: colorCast,
      threshold: thresholds.colorCastMax,
      passed: false,
      deduction: d,
      message: '存在明显色偏',
    });
  } else {
    checks.push({
      id: 'color',
      label: '色偏',
      metric: colorCast,
      threshold: thresholds.colorCastMax,
      passed: true,
      deduction: 0,
      message: '色彩平衡正常',
    });
  }

  if (entropy < thresholds.entropyMin) {
    deduction += 1.5;
    checks.push({
      id: 'entropy',
      label: '信息量',
      metric: entropy,
      threshold: thresholds.entropyMin,
      passed: false,
      deduction: 1.5,
      message: '亮度信息量低，画面可能大面积纯色或过曝',
    });
  } else {
    checks.push({
      id: 'entropy',
      label: '信息量',
      metric: entropy,
      threshold: thresholds.entropyMin,
      passed: true,
      deduction: 0,
      message: '信息量正常',
    });
  }

  const score = Math.max(1, Math.min(10, Math.round(10 - deduction)));
  return {
    score,
    details: {
      metrics: {
        laplacianVariance: round(laplacianVariance, 1),
        edgeDensity: round(edgeDensity, 3),
        meanLuma: round(meanLuma, 3),
        contrast: round(contrast, 3),
        highlightClipRatio: round(highlightClipRatio, 3),
        shadowClipRatio: round(shadowClipRatio, 3),
        colorCast: round(colorCast, 3),
        entropy: round(entropy, 2),
        width,
        height,
      },
      checks,
      algorithmVersion: LOCAL_ALGORITHM_VERSION,
      thresholdHash,
      analysisMaxEdge: thresholds.analysisMaxEdge,
    },
  };
}

export function summarizeDeductions(details: LocalScoreDetails): string {
  return details.checks
    .filter((check) => !check.passed)
    .map((check) => check.message)
    .join('；');
}
