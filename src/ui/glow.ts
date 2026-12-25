// The morning light the opening ends in, come to rest behind a screen: soft
// round lights low on the page, seen through fluted glass. Drawn once per
// screen, not per frame.
//
// Lights are placed on the 360 x 780 dp page the design was drawn on. Across,
// they stretch with the screen; upwards, they keep their distance to its lower
// edge, where the message box and the buttons are.

export type Scheme = 'light' | 'dark';

/** Middle and reach on the design's page, colour, strength. */
type Light = readonly [cx: number, cy: number, rx: number, ry: number, colour: string, strength: number];
type Glow = {
  lights: Record<Scheme, readonly Light[]>;
  /** Where the glass begins, and where it is all there, on the design's page. */
  glass: readonly [from: number, to: number];
  glassStrength: number;
};

export const PAGE = { width: 360, height: 780 } as const;
/** The shader has room for this many. */
export const LIGHTS = 5;

const HOME: Glow = {
  lights: {
    light: [
      [180, 830, 460, 400, '#fbd9b5', 0.95],
      [180, 870, 360, 310, '#f8a762', 0.9],
      [40, 850, 210, 170, '#f47f2e', 0.45],
      [330, 850, 210, 170, '#f2670d', 0.42],
    ],
    dark: [
      [180, 840, 460, 400, '#7a3413', 0.8],
      [180, 870, 360, 270, '#e0641c', 0.7],
      [180, 880, 200, 110, '#ffb070', 0.55],
    ],
  },
  glass: [470, 720],
  glassStrength: 0.8,
};

const VOICE: Glow = {
  lights: {
    light: [
      [180, 800, 520, 560, '#fbe3c8', 1],
      [180, 860, 460, 420, '#f7b581', 0.95],
      [20, 850, 300, 300, '#f8944d', 0.6],
      [350, 850, 300, 300, '#f2670d', 0.5],
      [180, 330, 250, 250, '#fde0c0', 0.8],
    ],
    dark: [
      [180, 860, 520, 430, '#7a3413', 0.8],
      [180, 880, 380, 240, '#e0641c', 0.7],
      [180, 330, 240, 240, '#a8481a', 0.55],
    ],
  },
  glass: [120, 640],
  glassStrength: 0.9,
};

export const GLOWS = { home: HOME, voice: VOICE } as const;
export type GlowName = keyof typeof GLOWS;

export function rgb(hex: string): [number, number, number] {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

/**
 * What the shader needs to draw a glow on a screen of this size. `top` is where
 * the drawing begins, in dp from the top of the screen; everything above it is
 * plain page.
 */
export function glowUniforms(name: GlowName, scheme: Scheme, ground: string, width: number, height: number, top = 0) {
  const glow = GLOWS[name];
  const kx = width / PAGE.width;
  // Lights above the middle of the page belong to what is drawn there.
  const y = (v: number) => (v > PAGE.height / 2 ? height - (PAGE.height - v) : (v / PAGE.height) * height) - top;
  const places: number[] = [];
  const colours: number[] = [];
  for (let i = 0; i < LIGHTS; i++) {
    const l = glow.lights[scheme][i];
    places.push(...(l ? [l[0] * kx, y(l[1]), l[2] * kx, l[3]] : [0, 0, 1, 1]));
    colours.push(...(l ? [...rgb(l[4]), l[5]] : [0, 0, 0, 0]));
  }
  return {
    uGround: rgb(ground),
    uPlace: places,
    uColour: colours,
    uGlass: [y(glow.glass[0]), Math.max(y(glow.glass[0]) + 1, y(glow.glass[1]))],
    uRib: width / Math.max(8, Math.round(width / 30)),
    uGlassStrength: glow.glassStrength * (scheme === 'light' ? 1 : 0.32),
  };
}

export const GLOW_SKSL = `
uniform float3 uGround;
uniform float4 uPlace[${LIGHTS}];
uniform float4 uColour[${LIGHTS}];
uniform float2 uGlass;
uniform float uRib;
uniform float uGlassStrength;

half4 main(float2 p) {
  float3 c = uGround;
  for (int i = 0; i < ${LIGHTS}; i++) {
    float d = length((p - uPlace[i].xy) / uPlace[i].zw);
    if (d < 1.0) c = mix(c, uColour[i].rgb, uColour[i].a * exp(-4.2 * d * d) * pow(1.0 - d, 0.6));
  }
  // One rib of the glass: a lit edge on the left, a shaded one on the right.
  float x = fract(p.x / uRib);
  float k = uGlassStrength * clamp((p.y - uGlass.x) / (uGlass.y - uGlass.x), 0.0, 1.0);
  float lit = x < 0.3 ? mix(0.30, 0.05, x / 0.3) : mix(0.05, 0.0, clamp((x - 0.3) / 0.5, 0.0, 1.0));
  float shade = 0.09 * smoothstep(0.74, 1.0, x);
  c = mix(c, float3(1.0), lit * k);
  c = mix(c, float3(0.376, 0.188, 0.063), shade * k);
  // A long gradient shows steps without this.
  c += (fract(52.9829189 * fract(dot(floor(p * 3.0), float2(0.06711056, 0.00583715)))) - 0.5) / 255.0;
  return half4(half3(clamp(c, 0.0, 1.0)), 1.0);
}
`;
