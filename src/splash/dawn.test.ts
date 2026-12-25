import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import { BUTTON, circle, END, flowerPath, LINE, LOOKS, NAME, piece, SHORT_END, shortened, stage, uniforms } from './dawn';

const phone = stage(360, 780);
const at = (t: number, scheme: 'light' | 'dark' = 'dark', s = phone) => uniforms(t, LOOKS[scheme], s, 1 / 3);
const flat = (u: ReturnType<typeof at>) => Object.values(u).flat();
/** Every 60th of a second, a little past the end. */
const frames = Array.from({ length: 260 }, (_, i) => i / 60);

describe('the system splash', () => {
  // It is on screen until the first frame of the opening, which must not be a change.
  it('has the same ground as the opening, in both themes', () => {
    const app = JSON.parse(readFileSync('app.json', 'utf8')) as { expo: { plugins: unknown[] } };
    const plugin = app.expo.plugins.find((p) => Array.isArray(p) && p[0] === 'expo-splash-screen') as [
      string,
      { backgroundColor: string; dark: { backgroundColor: string } },
    ];
    expect(plugin[1].backgroundColor).toBe(LOOKS.light.ground);
    expect(plugin[1].dark.backgroundColor).toBe(LOOKS.dark.ground);
  });

  it('is followed by a frame with nothing on it yet', () => {
    const first = at(0);
    expect(first.uRim).toBe(0);
    expect(first.uPage).toBe(0);
    expect(first.uDusk).toBe(0);
    expect(first.uCore).toBe(0);
    expect(first.uRise).toBeLessThan(0);
    expect(first.uBud).toBeLessThan(0);
  });
});

describe('the drawing', () => {
  it.each(['light', 'dark'] as const)('gets every uniform it declares, and no other (%s)', (scheme) => {
    const declared = [...LOOKS[scheme].sksl.matchAll(/uniform float(2?) (\w+);/g)].map((m) => [m[2], m[1] ? 2 : 1]);
    const given = Object.entries(at(1, scheme)).map(([k, v]) => [k, Array.isArray(v) ? v.length : 1]);
    expect(Object.fromEntries(given)).toEqual(Object.fromEntries(declared));
  });

  it.each(['light', 'dark'] as const)('is a number at every moment (%s)', (scheme) => {
    for (const t of frames) expect(flat(at(t, scheme)).every(Number.isFinite)).toBe(true);
  });

  it('eclipses from the middle: the circle only ever grows, and never moves sideways', () => {
    let before = -Infinity;
    for (const t of frames) {
      const { r } = circle(t, phone.y);
      expect(r).toBeGreaterThanOrEqual(before - 1e-9);
      before = r;
      expect(at(t).uC[0]).toBe(at(t).uSun[0]);
    }
    expect(circle(1.7, phone.y).y).toBeCloseTo(phone.y, 0); // still around the sun when it is a ring
  });

  it('ends on an upright flower and a horizon', () => {
    const last = at(END);
    expect(last.uSpin).toBeCloseTo(0);
    expect(last.uCurl).toBeCloseTo(0);
    expect(last.uOpen).toBeCloseTo(1);
    expect(last.uR + last.uC[1]!).toBeCloseTo(540); // its lowest point, as designed
  });
});

describe('the words', () => {
  it('come in piece by piece and are all there at the end', () => {
    const n = NAME.text.length;
    expect(piece(0, 0, n, NAME.overlap)).toBe(0);
    expect(piece(0.4, 0, n, NAME.overlap)).toBeGreaterThan(piece(0.4, n - 1, n, NAME.overlap));
    for (let i = 0; i < n; i++) expect(piece(1, i, n, NAME.overlap)).toBeCloseTo(1);
  });
});

describe('the short version', () => {
  it('never runs backwards, and has everything in place before it leaves', () => {
    for (let s = 0; s < SHORT_END + 0.4; s += 1 / 60) expect(shortened(s + 1 / 60)).toBeGreaterThan(shortened(s));
    expect(shortened(0)).toBe(0);
    expect(shortened(SHORT_END)).toBeGreaterThan(LINE.to);
    expect(Math.abs(at(shortened(SHORT_END)).uSpin)).toBeLessThan(0.01);
  });

  it('leaves the line up long enough to be read', () => {
    let s = 0;
    while (shortened(s) < LINE.to) s += 1 / 60;
    expect(SHORT_END - s).toBeGreaterThan(0.4);
  });
});

describe('the stage', () => {
  it('is the design itself on the phone it was drawn for', () => {
    expect(phone).toMatchObject({ scale: 1, left: 0, x: 180, y: 296, nameY: 430, lineY: 716 });
  });

  it.each([
    ['16:9 with a button bar', 360, 640, 48],
    ['a small phone', 320, 658, 24],
    ['18.5:9', 360, 740, 48],
    ['20:9', 412, 915, 24],
    ['21:9', 411, 960, 24],
    ['an open foldable', 673, 841, 24],
    ['a tablet on its side', 1280, 800, 24],
  ])('fits %s', (_, w, h, inset) => {
    const s = stage(w, h, inset);
    // The flower is in the middle.
    expect((s.x + s.left) * s.scale).toBeCloseTo(w / 2);
    // Horizon, button, line and navigation bar are in that order, without touching.
    const horizon = circle(END, s.y);
    const buttonTop = s.buttonY - 52 / s.scale;
    expect(buttonTop).toBeGreaterThan(horizon.y + horizon.r + 20);
    expect(s.lineY - 11).toBeGreaterThan(s.buttonY + 16);
    expect(s.height * s.scale - s.lineY * s.scale).toBeGreaterThan(inset + 8);
  });

  it('shows the button last', () => {
    expect(BUTTON.from).toBeGreaterThan(LINE.from);
    expect(BUTTON.to).toBeLessThan(END);
  });
});

describe('the mark', () => {
  it('has eight petals of the asked size', () => {
    const path = flowerPath(136);
    expect(path.match(/M/g)).toHaveLength(8);
    expect(path.startsWith('M 0.000 -68.000')).toBe(true);
  });
});
