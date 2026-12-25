// The mark as a voice moves it: eight petals, each as long as its share of the
// voice is loud. Left and right mirror each other, so it stays in balance.
// Kept apart from the drawing (VoiceFlower.tsx) so that it can be tested.
//
// Everything here runs on the UI thread, once per frame.

/** The website's artboard: a petal at rest reaches 10.2 units, and is 5.4 wide. */
export const UNIT = 10.2;
const BASE = 0.4;
const HALF_WIDTH = 2.7;
/** How much longer and wider a petal gets when its band is loud. */
const LONGER = 7;
const WIDER = 0.55;
/** Four cubics make an ellipse. */
const KAPPA = 0.5523;

/** Loudness of the five petals from the top one round to the bottom one, 0..1. */
export type Bands = [number, number, number, number, number];

type Path = {
  moveTo(x: number, y: number): unknown;
  cubicTo(x1: number, y1: number, x2: number, y2: number, x3: number, y3: number): unknown;
  close(): unknown;
};

/** Draw the flower round (x, y); `size` is from its middle to a petal's tip at rest, `turn` in degrees. */
export function addFlower(path: Path, x: number, y: number, size: number, bands: Bands, turn: number) {
  'worklet';
  const u = size / UNIT;
  for (let i = 0; i < 8; i++) {
    const band = bands[i <= 4 ? i : 8 - i] ?? 0;
    const tip = UNIT + LONGER * band;
    const a = HALF_WIDTH + WIDER * band; // half as wide
    const b = (tip - BASE) / 2; // half as long
    const c = BASE + b; // from the flower's middle to the petal's
    const angle = ((i * 45 + turn) * Math.PI) / 180;
    const sin = Math.sin(angle);
    const cos = Math.cos(angle);
    // (across, out) on the petal -> the screen
    const px = (across: number, out: number) => x + u * (across * cos + out * sin);
    const py = (across: number, out: number) => y + u * (across * sin - out * cos);
    const ka = KAPPA * a;
    const kb = KAPPA * b;
    path.moveTo(px(0, c + b), py(0, c + b));
    path.cubicTo(px(ka, c + b), py(ka, c + b), px(a, c + kb), py(a, c + kb), px(a, c), py(a, c));
    path.cubicTo(px(a, c - kb), py(a, c - kb), px(ka, c - b), py(ka, c - b), px(0, c - b), py(0, c - b));
    path.cubicTo(px(-ka, c - b), py(-ka, c - b), px(-a, c - kb), py(-a, c - kb), px(-a, c), py(-a, c));
    path.cubicTo(px(-a, c + kb), py(-a, c + kb), px(-ka, c + b), py(-ka, c + b), px(0, c + b), py(0, c + b));
    path.close();
  }
}

/**
 * Spread one loudness (all a microphone's level gives) over the petals: each
 * follows it in a rhythm of its own, so that a voice looks like one and not
 * like a pump. In silence they breathe, just.
 */
export function spread(level: number, t: number): Bands {
  'worklet';
  const band = (i: number) => {
    const own = 0.5 + 0.5 * Math.sin((8.2 - 0.7 * i) * t + 1.9 * i) * Math.sin((3.1 + 0.6 * i) * t + 0.7 * i);
    const breath = 0.03 + 0.03 * Math.sin(1.3 * t + 0.8 * i);
    return Math.min(1, level * (0.35 + 0.65 * own) * (1 - 0.06 * i) + breath * (1 - level));
  };
  return [band(0), band(1), band(2), band(3), band(4)];
}

/** Whisper's own voice is not measured; it gets the loudness speech usually has. */
export function talking(t: number): number {
  'worklet';
  return 0.42 + 0.4 * Math.sin(2.1 * t + 0.4) * Math.sin(0.9 * t + 1.3);
}

/** Go from `now` towards `goal`: `ms` is how long two thirds of the way take. */
export function approach(now: number, goal: number, dt: number, ms: number): number {
  'worklet';
  return goal + (now - goal) * Math.exp(-dt / ms);
}

/** Degrees per millisecond while it turns. */
export const SPIN = 360 / 6000;

/**
 * The flower's angle and speed a frame later. Told to stop, it comes to rest
 * upright: it looks the same every 45 degrees, so that is never far.
 */
export function spin(angle: number, speed: number, turning: boolean, dt: number): { angle: number; speed: number } {
  'worklet';
  if (turning) {
    const next = approach(speed, SPIN, dt, 300);
    return { angle: angle + next * dt, speed: next };
  }
  const next = approach(speed, 0, dt, 160);
  const rest = Math.ceil((angle - 0.01) / 45) * 45;
  return { angle: approach(angle, rest, dt, 260), speed: next };
}
