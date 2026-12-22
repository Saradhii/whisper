import { describe, expect, it } from 'vitest';

import { CATALOG, formatBytes, GB, isShortOfMemory } from './catalog';

describe('the catalog', () => {
  it('has one suggestion, and it comes first', () => {
    expect(CATALOG.filter((m) => m.suggested)).toEqual([CATALOG[0]]);
  });
  it('has distinct ids and files, and direct links', () => {
    expect(new Set(CATALOG.map((m) => m.id)).size).toBe(CATALOG.length);
    expect(new Set(CATALOG.map((m) => m.filename)).size).toBe(CATALOG.length);
    for (const m of CATALOG) expect(m.url).toMatch(/^https:\/\/huggingface\.co\/.+\/resolve\/main\/.+\.litertlm$/);
  });
});

describe('isShortOfMemory', () => {
  const [small, big] = CATALOG as [(typeof CATALOG)[0], (typeof CATALOG)[0]];
  it('allows for a phone reporting less than is on the box', () => {
    expect(isShortOfMemory(small, 5.5 * GB)).toBe(false);
    expect(isShortOfMemory(small, 3.7 * GB)).toBe(true);
    expect(isShortOfMemory(big, 11.2 * GB)).toBe(false);
    expect(isShortOfMemory(big, 7.5 * GB)).toBe(true);
  });
  it('says nothing when it does not know', () => {
    expect(isShortOfMemory(small, null)).toBe(false);
    expect(isShortOfMemory({ ...small, minRamBytes: 0 }, GB)).toBe(false);
  });
});

describe('formatBytes', () => {
  it('uses the unit people expect', () => {
    expect(formatBytes(2_481_831_936)).toBe('2.3 GB');
    expect(formatBytes(300 * 1024 ** 2)).toBe('300 MB');
    expect(formatBytes(0)).toBe('?');
  });
});
