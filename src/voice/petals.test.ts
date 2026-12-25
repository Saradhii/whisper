import { describe, expect, it } from 'vitest';

import { addFlower, approach, SPIN, spin, spread, talking, type Bands } from './petals';

/** Where the ends of the curves are: enough to know how far a petal reaches. */
function points(bands: Bands, turn = 0): { x: number; y: number }[] {
  const out: { x: number; y: number }[] = [];
  addFlower(
    {
      moveTo: (x, y) => out.push({ x, y }),
      cubicTo: (_a, _b, _c, _d, x, y) => out.push({ x, y }),
      close: () => undefined,
    },
    100,
    100,
    50,
    bands,
    turn,
  );
  return out;
}
const reach = (ps: { x: number; y: number }[]) => Math.max(...ps.map((p) => Math.hypot(p.x - 100, p.y - 100)));

describe('the flower of voice mode', () => {
  it('is as large as asked for in silence', () => {
    expect(reach(points([0, 0, 0, 0, 0]))).toBeCloseTo(50, 5);
  });

  it('is the same to the left and to the right', () => {
    const ps = points([0.9, 0.1, 0.6, 0.3, 0.8]);
    for (const p of ps) {
      const other = ps.some((q) => Math.abs(q.x - (200 - p.x)) < 1e-6 && Math.abs(q.y - p.y) < 1e-6);
      expect(other, `${p.x}, ${p.y}`).toBe(true);
    }
  });

  it('grows upwards when the first band is loud', () => {
    const top = Math.min(...points([1, 0, 0, 0, 0]).map((p) => p.y));
    const bottom = Math.max(...points([1, 0, 0, 0, 0]).map((p) => p.y));
    expect(100 - top).toBeGreaterThan(80);
    expect(bottom - 100).toBeCloseTo(50, 5);
  });

  it('keeps every petal between nothing and full, and louder means longer', () => {
    let quiet = 0;
    let loud = 0;
    for (let t = 0; t < 20; t += 0.05) {
      for (const level of [0, 0.3, 1, talking(t)]) {
        for (const band of spread(level, t)) {
          expect(band).toBeGreaterThanOrEqual(0);
          expect(band).toBeLessThanOrEqual(1);
        }
      }
      quiet += spread(0.1, t).reduce((a, b) => a + b, 0);
      loud += spread(0.9, t).reduce((a, b) => a + b, 0);
    }
    expect(loud).toBeGreaterThan(4 * quiet);
  });

  it('goes most of the way in the time given, at any frame rate', () => {
    let smooth = 0;
    for (let i = 0; i < 24; i++) smooth = approach(smooth, 1, 5, 120);
    expect(smooth).toBeCloseTo(approach(0, 1, 120, 120), 6);
    expect(smooth).toBeCloseTo(1 - Math.exp(-1), 6);
  });

  it('turns once in six seconds, and comes to rest upright', () => {
    let s = { angle: 0, speed: 0 };
    for (let i = 0; i < 300; i++) s = spin(s.angle, s.speed, true, 16);
    expect(s.speed).toBeCloseTo(SPIN, 4);
    const stoppedAt = s.angle;
    let last = s.angle;
    for (let i = 0; i < 200; i++) {
      s = spin(s.angle, s.speed, false, 16);
      expect(s.angle).toBeGreaterThanOrEqual(last - 1e-9); // never backwards
      last = s.angle;
    }
    expect(s.angle).toBeCloseTo(Math.round(s.angle / 45) * 45, 1);
    expect(s.angle - stoppedAt).toBeLessThanOrEqual(45);
  });
});
