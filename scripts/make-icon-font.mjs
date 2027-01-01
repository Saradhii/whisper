// Turn the icons in scripts/lucide into one small font the app can draw them from.
//
// Run: node scripts/make-icon-font.mjs
//
// The website draws Lucide icons as strokes of 1.75 on a grid of 24. A font can
// only hold filled shapes, so each stroke is outlined here at that width. The
// app gets what the site has without a drawing surface per icon.
//
// To add an icon, put its SVG from lucide.dev into scripts/lucide and run this
// again. Icons are numbered in alphabetical order; nothing outside
// src/ui/icons.gen.ts may rely on the numbers.
//
// Outputs:
//   assets/WhisperIcons.otf
//   src/ui/icons.gen.ts   name -> code point
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
const CanvasKit = await require('canvaskit-wasm')();
const opentype = require('opentype.js');

const SOURCE = join(ROOT, 'scripts/lucide');
const GRID = 24;
const STROKE = 1.75;
const EM = 960; // 40 font units to one of the grid
const FIRST = 0xe000;

const attrs = (tag) => Object.fromEntries([...tag.matchAll(/([\w-]+)="([^"]*)"/g)].map((m) => [m[1], m[2]]));

/** Every shape of an icon as a CanvasKit path, on the 24-unit grid. */
function shapes(svg) {
  const body = svg.slice(svg.indexOf('>', svg.indexOf('<svg')) + 1, svg.lastIndexOf('</svg>'));
  return [...body.matchAll(/<([a-z]+)( [^>]*)>/g)].map(([, tag, rest]) => {
    const a = attrs(rest);
    const n = (key, otherwise = 0) => (key in a ? Number(a[key]) : otherwise);
    const path = new CanvasKit.Path();
    if (tag === 'path') return CanvasKit.Path.MakeFromSVGString(a.d);
    if (tag === 'circle') return path.addCircle(n('cx'), n('cy'), n('r'));
    if (tag === 'line') return path.moveTo(n('x1'), n('y1')).lineTo(n('x2'), n('y2'));
    if (tag === 'rect') {
      const rect = CanvasKit.XYWHRect(n('x'), n('y'), n('width'), n('height'));
      return path.addRRect(CanvasKit.RRectXY(rect, n('rx', n('ry')), n('ry', n('rx'))));
    }
    throw new Error(`<${tag}> is not handled yet`);
  });
}

/** The strokes as one filled outline. */
function outline(svg) {
  let all = null;
  for (const shape of shapes(svg)) {
    const stroked = shape.stroke({ width: STROKE, cap: CanvasKit.StrokeCap.Round, join: CanvasKit.StrokeJoin.Round, precision: 40 });
    if (!stroked) throw new Error('a shape has no stroke');
    if (!all) all = stroked;
    else if (!all.op(stroked, CanvasKit.PathOp.Union)) throw new Error('shapes do not unite');
  }
  if (!all.simplify()) throw new Error('outline does not simplify');
  return all;
}

/** A path as closed contours: a start, and steps that are points (the last one is where the step ends). */
function contours(path) {
  const out = [];
  // The SVG form has no conics: Skia writes them as quadratics.
  for (const [, verb, numbers] of path.toSVGString().matchAll(/([A-Z])([^A-Z]*)/g)) {
    const v = (numbers.match(/-?\d*\.?\d+(?:e-?\d+)?/g) ?? []).map(Number);
    const points = Array.from({ length: v.length / 2 }, (_, i) => [v[2 * i], v[2 * i + 1]]);
    if (verb === 'M') out.push({ start: points[0], steps: [] });
    else if ('LQC'.includes(verb)) out.at(-1).steps.push(points);
    else if (verb !== 'Z') throw new Error(`path verb ${verb} is not handled`);
  }
  return out;
}

const corners = (c) => [c.start, ...c.steps.flat()];
const area = (ps) => ps.reduce((sum, [x, y], i) => sum + x * ps[(i + 1) % ps.length][1] - ps[(i + 1) % ps.length][0] * y, 0) / 2;
const inside = ([x, y], ps) =>
  ps.reduce((odd, [ax, ay], i) => {
    const [bx, by] = ps[(i + 1) % ps.length];
    return ay > y !== by > y && x < ((bx - ax) * (y - ay)) / (by - ay) + ax ? !odd : odd;
  }, false);

function reversed({ start, steps }) {
  const from = [start, ...steps.map((s) => s.at(-1))];
  return {
    start: from.at(-1),
    steps: steps.map((s, i) => [...s.slice(0, -1).reverse(), from[i]]).reverse(),
  };
}

/** Fonts fill by winding, so an outline that lies inside another has to run the other way round. */
function toGlyphPath(path) {
  const out = new opentype.Path();
  const at = ([x, y]) => [(x * EM) / GRID, EM - (y * EM) / GRID];
  const all = contours(path);
  for (const c of all) {
    const depth = all.filter((o) => o !== c && inside(c.start, corners(o))).length;
    const { start, steps } = area(corners(c)) > 0 === (depth % 2 === 0) ? c : reversed(c);
    out.moveTo(...at(start));
    for (const s of steps) out[['lineTo', 'quadTo', 'curveTo'][s.length - 1]](...s.flatMap(at));
    out.close();
  }
  return out;
}

const names = readdirSync(SOURCE).filter((f) => f.endsWith('.svg')).map((f) => f.slice(0, -4)).sort();
const glyphs = [
  new opentype.Glyph({ name: '.notdef', advanceWidth: EM, path: new opentype.Path() }),
  ...names.map((name, i) => {
    const svg = readFileSync(join(SOURCE, `${name}.svg`), 'utf8');
    return new opentype.Glyph({ name, unicode: FIRST + i, advanceWidth: EM, path: toGlyphPath(outline(svg)) });
  }),
];
const font = new opentype.Font({ familyName: 'Whisper Icons', styleName: 'Regular', unitsPerEm: EM, ascender: EM, descender: 0, glyphs });
writeFileSync(join(ROOT, 'assets/WhisperIcons.otf'), new Uint8Array(font.toArrayBuffer()));

const key = (name) => (/^\w+$/.test(name) ? name : `'${name}'`);
writeFileSync(
  join(ROOT, 'src/ui/icons.gen.ts'),
  `// Written by scripts/make-icon-font.mjs. Do not edit.
export const ICONS = {
${names.map((name, i) => `  ${key(name)}: 0x${(FIRST + i).toString(16)},`).join('\n')}
} as const;
`,
);
console.log(`${names.length} icons`);
