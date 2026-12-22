import path from 'path';
import { defineConfig } from 'vitest/config';

// The assistant against a real model (`npm run test:model`). Not part of
// `npm run check`: it needs a model file and the desktop engine host, and
// skips with instructions when either is missing. See
// src/engine/testing/assistant.real.test.ts.
export default defineConfig({
  resolve: { alias: { '@': path.resolve(__dirname) } },
  test: { include: ['src/**/*.real.test.ts'], fileParallelism: false },
});
