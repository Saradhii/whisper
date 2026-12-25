import { describe, expect, it } from 'vitest';

import { darkColors, lightColors, type Colors } from './palette';

function luminance(hex: string): number {
  const channel = (at: number) => {
    const v = parseInt(hex.slice(at, at + 2), 16) / 255;
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5);
}

function contrast(a: string, b: string): number {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (light + 0.05) / (dark + 0.05);
}

describe.each([
  ['light', lightColors],
  ['dark', darkColors],
])('the %s palette', (_, c: Colors) => {
  const grounds = ['bg', 'sheet', 'well', 'bubble'] as const;

  it.each(['ink', 'ink2', 'ink3', 'deep', 'green', 'danger'] as const)('has %s words anyone can read on every ground', (word) => {
    for (const ground of grounds) expect(contrast(c[word], c[ground]), `${word} on ${ground}`).toBeGreaterThanOrEqual(4.5);
  });

  it('has buttons and orange labels anyone can read', () => {
    expect(contrast(c.onButton, c.button)).toBeGreaterThanOrEqual(7);
    expect(contrast(c.deep, c.soft)).toBeGreaterThanOrEqual(4.5);
  });

  it('has an orange that stands out as a mark', () => {
    for (const ground of ['bg', 'sheet'] as const) expect(contrast(c.orange, c[ground])).toBeGreaterThanOrEqual(2.8);
  });
});
