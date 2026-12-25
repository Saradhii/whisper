import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import { ICONS } from './icons.gen';

describe('the icon font', () => {
  it('was made from the drawings in scripts/lucide', () => {
    const drawings = readdirSync(join(__dirname, '../../scripts/lucide')).filter((f) => f.endsWith('.svg'));
    expect(Object.keys(ICONS).sort()).toEqual(drawings.map((f) => f.slice(0, -4)).sort());
  });

  it('gives every icon a character of its own, outside of any language', () => {
    const codes = Object.values(ICONS);
    expect(new Set(codes).size).toBe(codes.length);
    for (const code of codes) expect(code >= 0xe000 && code <= 0xf8ff).toBe(true);
  });
});
