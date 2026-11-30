import { parentPort } from 'node:worker_threads';
import { scorePixels } from '../image/localScoreCore';
import { decodeOriented, renderImage, type RenderOptions } from '../image/renderCore';
import { buildCameraLook } from '../image/cameraLook';
import type { LocalScoreThresholds } from '../domain/types';

interface ScorePayload {
  inputPath: string;
  thresholds: LocalScoreThresholds;
  thresholdHash: string;
}

type WorkerRequest =
  | { id: number; kind: 'score'; payload: ScorePayload }
  | { id: number; kind: 'render'; payload: RenderOptions }
  | { id: number; kind: 'camera-match'; payload: { inputPath: string } };

async function handle(request: WorkerRequest): Promise<unknown> {
  if (request.kind === 'score') {
    const image = await decodeOriented(request.payload.inputPath, request.payload.thresholds.analysisMaxEdge);
    return scorePixels(
      image.data,
      image.width,
      image.height,
      request.payload.thresholds,
      request.payload.thresholdHash,
    );
  }
  if (request.kind === 'camera-match') {
    return buildCameraLook(request.payload.inputPath);
  }
  const result = await renderImage(request.payload);
  if (request.payload.outputPath) {
    return { width: result.width, height: result.height, outputPath: request.payload.outputPath };
  }
  return { width: result.width, height: result.height, buffer: result.buffer };
}

if (!parentPort) throw new Error('imageWorker 必须在 worker_threads 中运行');
const port = parentPort;

port.on('message', (request: WorkerRequest) => {
  handle(request)
    .then((result) => port.postMessage({ id: request.id, ok: true, result }))
    .catch((error: unknown) => {
      port.postMessage({
        id: request.id,
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      });
    });
});
