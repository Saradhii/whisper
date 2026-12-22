import path from 'path';
import { defineConfig } from 'vitest/config';

// Tests cover the pure modules (the assistant, parsers, stores) —
// anything importing react-native/expo stays out and is exercised on-device.
export default defineConfig({
  resolve: { alias: { '@': path.resolve(__dirname) } },
  // *.live.test.ts makes real network calls and is run on demand via
  // `npm run test:live` — a third party being down must not fail a build.
  // *.real.test.ts runs a real model of a few GB on the desktop engine host,
  // via `npm run test:model` — a machine without the model must not fail a build.
  test: {
    include: ['src/**/*.test.ts'],
    exclude: ['**/node_modules/**', '**/*.live.test.ts', '**/*.real.test.ts'],
  },
});
