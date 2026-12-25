// Generate every app-icon raster from one drawing.
//
// Run: node scripts/make-icons.mjs
//
// The mark is the website's: a white flower of eight petals on an orange tile.
// It is defined once, here, and the PNGs are just different
// framings of it. Editing the icon means editing this file and running it again.
// It draws with CanvasKit, which react-native-skia brings along, so it runs
// anywhere `npm ci` has run and needs no browser.
//
// Outputs:
//   assets/icon.png                 1024, opaque square — iOS masks it itself
//   assets/adaptive-foreground.png  1024, transparent, the flower alone
//   assets/adaptive-background.png  1024, the orange ground alone
//   assets/adaptive-monochrome.png  1024, flat silhouette for Android 13 themed icons
//   assets/flower.png                192, transparent, the flower for use inside the app
//
// Android composites foreground over background and then applies the launcher's
// own mask, which is why nothing here has rounded corners.
import { writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
const CanvasKit = await require('canvaskit-wasm')();
const SIZE = 1024;

// The website's icon.svg: the tile's gradient from top to bottom, and how much
// of the tile the flower takes, tip to tip.
const TILE = ['#f5905a', '#e8733a'];
const SHARE = 0.584;
// An adaptive icon is 108 dp, of which the launcher shows the middle 72.
const SHOWN = 72 / 108;

/** `size` is the visible tile, in pixels, in the middle of the image. */
function ground(canvas, size) {
  const top = (SIZE - size) / 2;
  const paint = new CanvasKit.Paint();
  paint.setShader(
    CanvasKit.Shader.MakeLinearGradient(
      [0, top],
      [0, top + size],
      TILE.map((c) => CanvasKit.parseColorString(c)),
      null,
      CanvasKit.TileMode.Clamp,
    ),
  );
  canvas.drawPaint(paint);
}

/** Eight petals round the middle, in the units of the site's 24-unit artboard (10.2 to a tip). */
function flower(canvas, size) {
  const paint = new CanvasKit.Paint();
  paint.setAntiAlias(true);
  paint.setColor(CanvasKit.WHITE);
  const unit = (size * SHARE) / 2 / 10.2;
  canvas.save();
  canvas.translate(SIZE / 2, SIZE / 2);
  canvas.scale(unit, unit);
  for (let i = 0; i < 8; i++) {
    canvas.drawOval(CanvasKit.LTRBRect(-2.7, -10.2, 2.7, -0.4), paint);
    canvas.rotate(45, 0, 0);
  }
  canvas.restore();
}

/** The flower as the app itself shows it: white, to be tinted, and out to the edges. */
const MARK = 192;

const IMAGES = {
  'icon.png': (c) => {
    ground(c, SIZE);
    flower(c, SIZE);
  },
  'adaptive-foreground.png': (c) => flower(c, SIZE * SHOWN),
  'adaptive-background.png': (c) => ground(c, SIZE * SHOWN),
  'adaptive-monochrome.png': (c) => flower(c, SIZE * SHOWN),
  'flower.png': (c) => {
    c.scale(MARK / SIZE, MARK / SIZE);
    flower(c, SIZE / SHARE);
  },
};

for (const [name, draw] of Object.entries(IMAGES)) {
  const size = name === 'flower.png' ? MARK : SIZE;
  const surface = CanvasKit.MakeSurface(size, size);
  const canvas = surface.getCanvas();
  canvas.clear(CanvasKit.TRANSPARENT);
  draw(canvas);
  surface.flush();
  writeFileSync(join(ROOT, 'assets', name), surface.makeImageSnapshot().encodeToBytes());
  console.log(`wrote assets/${name}`);
}
