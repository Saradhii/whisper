import { describe, expect, it } from 'vitest';

import { BUNDLED_MODEL_ID } from './bundled';
import { CATALOG } from './catalog';

// The prebuild plugin is plain JS and cannot import the TS catalog, so it
// carries its own copy of the file name and URL. If they drift, the APK ships
// a file the app never looks for (or downloads the wrong model into it).
// eslint-disable-next-line @typescript-eslint/no-require-imports
const plugin = require('../../plugins/withBundledModel') as { FILENAME: string; URL: string };

describe('bundled model', () => {
  const spec = CATALOG.find((m) => m.id === BUNDLED_MODEL_ID);

  it('is a single-file catalog model', () => {
    expect(spec).toBeDefined();
    expect(spec!.files).toHaveLength(1);
  });

  it('is the same file the prebuild plugin puts in the APK', () => {
    expect(spec!.files[0]).toMatchObject({ filename: plugin.FILENAME, url: plugin.URL });
  });
});
