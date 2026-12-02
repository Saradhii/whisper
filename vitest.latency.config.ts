import path from 'path';
import { defineConfig } from 'vitest/config';

// End-to-end turn latency against the real GGUF (`npm run bench:turn`).
// Not part of `npm run check`: it needs the same out-of-repo model and runner
// as `npm run eval:real` and skips with instructions when they are missing.
// Thread count and batch default to the phone's (4 / 512); override with
// WHISPER_EVAL_THREADS / WHISPER_EVAL_BATCH.
process.env.WHISPER_EVAL_THREADS ??= '4';
process.env.WHISPER_EVAL_BATCH ??= '512';
process.env.WHISPER_EVAL_GPU ??= 'false';

export default defineConfig({
  resolve: { alias: { '@': path.resolve(__dirname) } },
  test: {
    include: ['src/**/*.latency.ts'],
    fileParallelism: false,
    testTimeout: 7_200_000,
    hookTimeout: 600_000,
  },
});
