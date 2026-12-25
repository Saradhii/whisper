// The opening, as plain arithmetic: where everything is at second `t`.
//
// A sun rises behind fluted glass, is eclipsed from its own centre outwards, and
// the ring that leaves opens into a horizon while the flower opens where the sun
// was. One circle does all of it (the moon, then the ring, then the horizon) and
// the drawing is in dawnShader.ts. Nothing here remembers the previous frame:
// the same `t` always gives the same picture, which is what makes it possible to
// skip, to play it faster, and to check it without a phone (dawn.test.ts).
//
// The functions marked 'worklet' run on the UI thread.
import { DAY_SKSL, NIGHT_SKSL } from './dawnShader';

/** When the picture is complete, in seconds. */
export const END = 3.7;

/** The words, in seconds: the name, then the line under it. */
export const NAME = { text: 'Whisper', size: 40, from: 1.98, to: 2.42, tracking: -1.2, blur: 5, rise: 10, overlap: 0.82 };
export const LINE = { text: 'Runs entirely on this phone', size: 13, from: 2.42, to: 2.85, tracking: 0, blur: 3, rise: 6, overlap: 0.7 };
/** The button of the very first opening comes last. */
export const BUTTON = { from: 2.75, to: 3.25 };

// The design is 360 dp wide. Its centre line and all sizes are fixed; only the
// height differs from phone to phone.
const WIDTH = 360;
const CENTER = WIDTH / 2;
/** On a shorter screen (an old 16:9 phone, a foldable, a tablet) it is scaled by height
 *  instead: the button and the line need the dark below the horizon. */
const LEAST_HEIGHT = 760;
const SUN = 150;
const MOON = 112;
/** The horizon: the same circle, much larger. */
const HORIZON = 430;
/** From the middle of the sun down to the lowest point of the horizon. */
const DROP = 244;
/** The flower, tip to tip, and its radius in the icon's own units. */
const FLOWER = 136;
const FLOWER_UNITS = 10.2;

const SPEAK = 0.92;
const ECLIPSE = 1.2;
const LET_GO = 1.66;
const BLOOM = 1.7;

export type Scheme = 'light' | 'dark';

/**
 * What differs between day and night. These are the website's colours; the rest
 * of the app follows (palette.ts). `ground` is also the colour of the system's
 * own splash in app.json, so that the first frame is not a change.
 */
export const LOOKS = {
  dark: {
    sksl: NIGHT_SKSL,
    ground: '#1e1914', name: '#f5eee4', line: '#b3a797', flower: '#ff9a52', button: '#f5eee4', onButton: '#26201a',
    corona: 0.7, dawn: 0.95, bead: 2.6, wide: 165, pool: 122, core: 1.5, shade: 0, pageEnd: 0, dusk: 0,
  },
  light: {
    sksl: DAY_SKSL,
    ground: '#f7f6f2', name: '#26201a', line: '#57514a', flower: '#f2670d', button: '#26201a', onButton: '#ffffff',
    corona: 0.42, dawn: 0.34, bead: 0.95, wide: 250, pool: 170, core: 1.2, shade: 1, pageEnd: 0.3, dusk: 0.25,
  },
} as const;

export type Look = (typeof LOOKS)[Scheme];

export type Stage = {
  /** Screen dp per design dp. */
  scale: number;
  /** How far the design's left edge is from the screen's, in design dp. */
  left: number;
  width: number;
  height: number;
  /** The middle of the sun, the ring and the flower. */
  x: number;
  y: number;
  /** Baselines of the words, and the lower edge of the button. */
  nameY: number;
  lineY: number;
  buttonY: number;
};

/** Fit the design to a screen (in dp). `bottomInset` is what the system's navigation bar takes. */
export function stage(width: number, height: number, bottomInset = 0): Stage {
  const scale = Math.min(width / WIDTH, height / LEAST_HEIGHT);
  const w = width / scale;
  const h = height / scale;
  const y = (h * 296) / 780;
  const lineY = h - Math.max(64, bottomInset / scale + 16);
  return { scale, left: (w - WIDTH) / 2, width: w, height: h, x: CENTER, y, nameY: y + 134, lineY, buttonY: lineY - 33 };
}

/**
 * Later launches: the same opening in two seconds. It starts at more than twice
 * the speed and slows down into the last frame.
 */
export const SHORT_END = 2;
export function shortened(seconds: number): number {
  'worklet';
  const s = Math.min(seconds, 2.6);
  return 2.35 * s - 0.3 * s * s;
}

// --- easing ---
function clamp(x: number): number {
  'worklet';
  return Math.min(1, Math.max(0, x));
}
function mix(a: number, b: number, k: number): number {
  'worklet';
  return a + (b - a) * k;
}
/** 0..1 through [a, b]. */
export function part(t: number, a: number, b: number): number {
  'worklet';
  return clamp((t - a) / (b - a));
}
export function outCubic(x: number): number {
  'worklet';
  return 1 - (1 - x) ** 3;
}
/** 0..1 through [a, b], at rest at both ends. */
function ease(t: number, a: number, b: number): number {
  'worklet';
  const x = part(t, a, b);
  return x * x * (3 - 2 * x);
}
/** 0..1, at rest at both ends: `a` is how lazy the start is, `b` how long it settles. */
function settle(x: number, a: number, b: number): number {
  'worklet';
  return 1 - (1 - clamp(x) ** a) ** b;
}

/** The circle. It opens from the sun's own centre, slows into the ring, then keeps going. */
export function circle(t: number, y: number): { y: number; r: number; open: number } {
  'worklet';
  const open = settle((t - LET_GO) / 0.9, 1.9, 4.5);
  const r = mix(-3, MOON, settle((t - ECLIPSE) / 0.56, 1.45, 2.4));
  return { y: mix(y, y + DROP - HORIZON, open ** 1.6), r: mix(r, HORIZON, open), open };
}

/** Everything the shader needs for second `t`. `pixel` is one device pixel in design dp. */
export function uniforms(t: number, look: Omit<Look, 'sksl'>, s: Stage, pixel: number) {
  'worklet';
  const { y, r, open } = circle(t, s.y);
  const total = ease(t, 1.36, 1.6); // how complete the eclipse is
  const near = ease(t, ECLIPSE, ECLIPSE + 0.22);
  const up = settle((t - LET_GO) / 0.72, 1.8, 2.8); // the light spreads along the horizon
  const flicker = 1 + 0.06 * Math.sin(9 * (t - 1.5)) * total;
  const breath = look.corona * (1 + 0.07 * Math.sin(2.4 * (t - 2.5)));
  return {
    uSun: [s.x, s.y],
    uRib: t,
    uRise: t - 0.14,
    uSpeak: t - SPEAK,
    uSunR: mix(SUN, 100, settle((t - 1.18) / 0.46, 1.6, 1.8)),
    uEdge: mix(8, 30, total),
    uBody: 1 - ease(t, 1.38, 1.66),
    uPage: mix(ease(t, 0.2, 1.1), look.pageEnd, ease(t, 1.3, 1.85)),
    uDusk: look.dusk * ease(t, 1.2, 1.55) * (1 - ease(t, 1.68, 2.15)),
    uC: [s.x, y],
    uR: r,
    uAng: Math.PI / 2, // the light gathers at the foot of the ring
    uWide: mix(mix(90, 70, total), look.wide, up),
    uRim: near * mix(flicker, breath, ease(t, LET_GO, 2.3)),
    uAll: 1 - ease(t, LET_GO + 0.02, LET_GO + 0.32),
    uBead: mix(look.bead * total, look.dawn, up),
    uBeadR: mix(12, look.pool, up),
    uOpen: open,
    uShade: look.shade * near * (1 - ease(t, LET_GO, 2)),
    uCore: look.core * ease(t, 1.62, 1.82) * (1 - 0.93 * ease(t, 1.8, 2.3)),
    uBud: t - BLOOM,
    uSpin: -0.7854 * (1 - outCubic(part(t, BLOOM, END))),
    uHole: ease(t, 2.35, 2.75),
    uCurl: 1.25 * (1 - settle((t - BLOOM) / 0.72, 1.3, 3)),
    uUnit: FLOWER / 2 / FLOWER_UNITS,
    uPx: pixel,
    uT: t,
    uH: s.height,
  };
}

/** How far piece `i` of `n` is, when a text comes in piece by piece. */
export function piece(p: number, i: number, n: number, overlap: number): number {
  'worklet';
  const span = 1 / (1 + (n - 1) * (1 - overlap));
  return outCubic(clamp((p - i * span * (1 - overlap)) / span));
}

/** The mark: eight petals round 0,0, as an SVG path. `size` is tip to tip. */
export function flowerPath(size: number): string {
  const u = size / 2 / FLOWER_UNITS;
  const f = (n: number) => (n * u).toFixed(3);
  return Array.from({ length: 8 }, (_, i) => {
    const a = (i * Math.PI) / 4;
    const [sin, cos] = [Math.sin(a), Math.cos(a)];
    const tip = `${f(10.2 * sin)} ${f(-10.2 * cos)}`;
    const base = `${f(0.4 * sin)} ${f(-0.4 * cos)}`;
    const arc = `A ${f(2.7)} ${f(4.9)} ${i * 45} 0 1`;
    return `M ${tip} ${arc} ${base} ${arc} ${tip} Z`;
  }).join(' ');
}
