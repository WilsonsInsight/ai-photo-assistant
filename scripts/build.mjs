import { build } from 'esbuild';
import { mkdir } from 'node:fs/promises';

await mkdir('dist', { recursive: true });
await mkdir('public', { recursive: true });

const common = {
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'cjs',
  sourcemap: true,
  logLevel: 'info',
};

// Native modules stay external so prebuilt binaries are used directly.
const nativeExternals = ['sharp', 'better-sqlite3', 'express', 'flashraw'];

await build({
  ...common,
  entryPoints: ['src/server.ts'],
  outfile: 'dist/server.js',
  external: nativeExternals,
});

await build({
  ...common,
  entryPoints: ['src/workers/imageWorker.ts'],
  outfile: 'dist/imageWorker.js',
  external: ['sharp', 'flashraw'],
});

await build({
  bundle: true,
  platform: 'browser',
  target: 'es2022',
  format: 'esm',
  entryPoints: ['src/client/main.ts'],
  outfile: 'public/app.js',
  sourcemap: true,
  logLevel: 'info',
});
