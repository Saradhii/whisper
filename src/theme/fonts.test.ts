// A face without its file is not an error on Android, only the wrong letters.
import { existsSync, readFileSync } from 'node:fs';
import { basename, extname, join } from 'node:path';

import { expect, test } from 'vitest';

const ROOT = join(__dirname, '../..');
const read = (path: string) => readFileSync(join(ROOT, path), 'utf8');

type Plugin = string | [string, { android?: { fonts?: string[] } }];
const plugins = JSON.parse(read('app.json')).expo.plugins as Plugin[];
const builtIn = plugins.flatMap((p) => (Array.isArray(p) && p[0] === 'expo-font' ? (p[1].android?.fonts ?? []) : []));

test('every face the app uses is built into the Android app under its own name', () => {
  const faces = [...read('src/theme/type.ts').matchAll(/= face\('(\w+)'\)/g)].map((m) => m[1]);
  expect(faces.length).toBeGreaterThan(0);
  expect(builtIn.map((f) => basename(f, extname(f))).sort()).toEqual(faces.sort());
});

test('the built-in font files exist', () => {
  expect(builtIn.filter((f) => !existsSync(join(ROOT, f)))).toEqual([]);
});
