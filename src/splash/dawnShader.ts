// The one drawing behind the opening: fluted glass, the sun behind it, the circle
// that covers it and becomes the horizon, and the flower. Everything is worked
// out per pixel from the uniforms that dawn.ts computes, so there is no texture,
// no noise and nothing that carries over from one frame to the next.
//
// Coordinates are the design's own (360 wide, see stage() in dawn.ts), so the
// numbers in here are dp on the phone it was drawn for. The glass has ribs 30 dp
// wide; 180 is the middle. A theme only supplies how light becomes colour.

const shader = (theme: string) => `
uniform float2 uSun;      // where the sun ends, dp
uniform float uRib;       // seconds since the first rib starts to land
uniform float uRise;      // seconds since the sun leaves the bottom edge
uniform float uSpeak;     // seconds since it starts to speak
uniform float uSunR;
uniform float uEdge;      // softness of the sun's edge, dp
uniform float uBody;      // light of the sun's body, 1 .. 0 when it is covered
uniform float uPage;      // warmth of the page behind the glass, more towards the bottom
uniform float uDusk;      //   and all over: the sky while the sun is covered
uniform float2 uC;        // the circle: centre
uniform float uR;         //   radius
uniform float uAng;       //   where on it the light sits, rad, y down
uniform float uWide;      //   half width of that light along the rim, dp
uniform float uRim;       //   strength of the rim and its corona
uniform float uAll;       //   lit all the way round, 0..1
uniform float uBead;      // the bead on the rim, which grows into the dawn: strength
uniform float uBeadR;     //   its size, dp
uniform float uOpen;      // 0 ring .. 1 horizon
uniform float uShade;     // the moon's shadow side
uniform float uCore;      // warmth in the middle, before the petals
uniform float uBud;       // seconds since the petals start
uniform float uSpin;
uniform float uCurl;      // the petals unwind by this much, rad
uniform float uHole;
uniform float uUnit;      // dp per flower unit
uniform float uPx;        // one device pixel in dp
uniform float uT;
uniform float uH;         // height of the screen, dp

const float P = 30.0;
float ss(float a, float b, float x) { return smoothstep(a, b, x); }
float outc(float x) { x = 1.0 - clamp(x, 0.0, 1.0); return 1.0 - x * x * x; }
float bump(float x) { x = sin(3.14159 * clamp(x, 0.0, 1.0)); return x * x; }
${theme}

half4 main(float2 xy) {
  // ---- the glass: each rib is a small cylinder lens showing a mirrored, bent slice
  float id = floor(xy.x / P), u = xy.x / P - id, s = u - .5;
  float d = abs(id - 5.5) - .5;                        // 0 at the centre pair .. 5
  float land = clamp((uRib - d * .034) / .38, 0., 1.), on = outc(land);
  float2 qn = xy - uC;
  float rn = max(length(qn), 1e-3), D = rn - uR;       // the circle, unbent
  float calm = uOpen * ss(10., 210., D);               // the glass softens towards the bottom of the last frame
  float k = on * mix(1., .62, uOpen) * (1. - .5 * calm);
  float2 q = float2((id + .5 + mix(s, -s * (3.3 + 4. * s * s), k)) * P, xy.y);

  // ---- the sun behind it, late in the outer ribs
  float x = clamp((uRise - d * .033) / 1.02, 0., 1.);
  float sy = mix(uH + 175., uSun.y, outc(pow(x, 1.35)));
  float say = uSpeak - d * .020;                       // one phrase of two syllables, from the centre out
  float tall = (bump(say / .20) + 1.05 * bump((say - .175) / .26)) * (.62 + .38 * sin(id * 2.4 + 1.)) * SPEAK;
  float2 sp = q - float2(uSun.x, sy);
  sp.y /= 1. + tall;
  sp.y *= mix(1., .66, ss(-20., 60., sp.y));           // it trails light below
  float sd = length(sp), v = sp.y / uSunR;
  float cov = (1. - ss(-uEdge, uEdge, sd - uSunR)) * (1. - .94 * ss(-.10, 1.12, v));
  float body = BODY * (1. - .45 * ss(-.8, .7, v)) + LIMB * exp(-max(uSunR - sd, 0.) / 20.) * ss(.3, -.9, v);
  float halo = HALO * exp(-max(sd - uSunR * .8, 0.) / 80.) * ss(0., .25, uRise);
  float h = uDusk + PAGE * uPage * ss(.30, 1.22, length(float2((q.x - 180.) / 270., xy.y / uH)));
  h = mix(h + halo * uBody, max(body, h), cov * uBody);

  // ---- light round the circle, seen through the glass: corona, then the glow under the horizon
  float2 L = float2(cos(uAng), sin(uAng));
  float2 qc = float2((id + .5 + s * mix(1., mix(2.2, 1.7, uOpen), k)) * P, xy.y) - uC;   // softer light, gentler lens
  float r = max(length(qc), 1e-3), dd = max(r - uR, 0.);
  float sa = atan(L.x * qc.y - L.y * qc.x, dot(qc, L)) * uR;
  float w2 = uWide * uWide;
  float spread = mix(exp(-sa * sa / (w2 * (1. + dd / 110.))), 1., uAll * .55);
  float wisp = 1. + .05 * sin(id * 1.3 + uT * 1.9) + .03 * sin(id * 2.1 - uT * 1.3);
  h += (1.0 * exp(-dd / (5. + uR * .03)) + .75 * exp(-dd / (13. + uR * .10)) + .40 * exp(-dd / (30. + uR * .15))) * uRim * spread * wisp;
  float2 o = (mix(qn, qc, ss(16., 60., uBeadR)) - L * uR) / float2(1., 1.1);
  float bead = uBead * exp(-dot(o, o) / (uBeadR * uBeadR));
  h = (h + bead * wisp) * (1. - .72 * uOpen * ss(50., 215., D));   // the last frame is calm where the small line sits

  // ---- the glass surface
  float xr = u * P, clear = (1. - .25 * uOpen) * (1. - .55 * calm);
  float edge = 1. - ss(.7, .7 + uPx * 1.5, xr);
  float sheen = 1. - clamp(xr / 11., 0., 1.); sheen *= sheen;
  float shade = ss(.72, 1., u) * (1. + 1.2 * sin(3.14159 * land) * step(land, .999));
  float gy = (xy.y / uH - land * 1.7 + .35) / .28, gx = (xr - 1.6) / 1.1;
  float gl = exp(-gy * gy) * ss(0., .1, land) * (1. - ss(.7, 1., land));
  float glx = exp(-gx * gx), glw = 1. - clamp(xr / 5., 0., 1.);
  float gk = on * clear;

  // ---- inside the circle: clear ground, the core, and the light of the rim itself
  float sn = atan(L.x * qn.y - L.y * qn.x, dot(qn, L)) * uR;
  float along = exp(-sn * sn / (w2 * 1.25)), rim = mix(along, 1., uAll);
  float in_ = ss(uPx, -uPx, D);
  float2 co = xy - uSun;
  float hi = uCore * exp(-dot(co, co) / 420.) + .06 * uCore * exp(-dot(co, co) / 5200.);
  if (D < 1.) hi += uRim * rim * (.55 * exp(D / (3. + uR * .016)) + MIST * uOpen * exp(D / 34.)) + bead * exp(D / 5.);
  float line = exp(-abs(D) / (.9 + uR * .0016 + .35 * uAll + SWELL * uAll * exp(-sn * sn / 900.))) * uRim * rim * RIMLINE;
  float lit = 1. - exp(-h * 1.5), out_ = (1. - in_) * exp(-line);
  half3 col = ramp(mix(glass(h, edge * gk, sheen * gk, shade * gk) + gl * (glx * GLINT + glw * .10), hi, in_) + line);
  col = surface(col, lit, edge * gk * out_, sheen * gk * out_, shade * gk * out_, gl * out_, glx, glw);
  col *= half3(1.) - MOONSHADE * half(uShade * in_ * (.5 - .5 * dot(qn / rn, L)) * exp(min(D, 0.) / 34.));

  // ---- the flower
  float2 f = co / uUnit;
  float fr = length(f), px = uPx / uUnit;
  if (fr < 11. && uBud > 0.) {
    float acc = 0.;
    // drawn in order of angle from this pixel, so every petal overlaps the next all the way round
    float first = ceil((atan(f.x, -f.y) - 3.14159 - uSpin + uCurl) / .7853982);
    for (int i = 0; i < 8; i++) {
      float fi = mod(first + float(i), 8.);
      float a = clamp(uBud / .72, 0., 1.);
      float len = 1. - pow(1. - pow(a, 1.25), 3.2), wid = outc(a);
      float th = fi * .7853982 + uSpin - uCurl;
      float2 ax = float2(sin(th), -cos(th));
      float2 l = float2(dot(f, float2(-ax.y, ax.x)), dot(f, ax));
      float tip = mix(.3, 10.2, len), base = mix(-.5 * min(1., tip * .5), .4, uHole);
      float2 rad = float2(2.7 * mix(min(1., .10 + tip * .095), 1., wid * wid * wid), (tip - base) * .5);
      l.y -= (tip + base) * .5;
      float2 n = l / rad;
      float ln = length(n), dist = ln * (ln - 1.) / max(length(n / rad), 1e-4);
      float c1 = (1. - ss(-px * .5, px * .5, dist)) * ss(.04, .32, a);
      float young = 1. - ss(.1, 1., a);
      col = mix(col, col * SHADOW, half((1. - ss(0., 1.6, dist)) * young * .7 * ss(0., .15, a) * acc));
      col = mix(col, mix(FLOWER, YOUNG, half(clamp(young * 1.25 * ss(.5, 8., fr), 0., 1.))), half(c1));
      acc = max(acc, c1);
    }
  }
  float n = fract(52.9829189 * fract(dot(floor(xy / uPx), float2(.06711056, .00583715))));
  float n2 = fract(52.9829189 * fract(dot(floor(xy / uPx) + 47., float2(.00583715, .06711056))));
  return half4(col + half((n + n2 - 1.) / 255. * ss(0., .05, uRib)), 1.);
}
`;

export const NIGHT_SKSL = shader(`
const float BODY = 1.15, LIMB = 1.5, HALO = .50, PAGE = .24, SPEAK = .30, RIMLINE = 3.2, MIST = .42, GLINT = .55, SWELL = 0.;
const half3 GROUND = half3(.1176,.0980,.0784), FLOWER = half3(1.,.604,.322), YOUNG = half3(1.,.90,.80), SHADOW = half3(.80,.52,.34), MOONSHADE = half3(0.);
half3 ramp(float h) {      // night, burnt brown, #b34700, #f2670d, #ff9a52, cream
  float v = 1. - exp(-h);
  half3 o = mix(GROUND, half3(.310,.172,.090), half(ss(0., .36, v)));
  o = mix(o, half3(.700,.290,.045), half(ss(.18, .58, v)));
  o = mix(o, half3(.950,.425,.090), half(ss(.44, .74, v)));
  o = mix(o, half3(1.,.615,.335), half(ss(.64, .84, v)));
  o = mix(o, half3(1.,.800,.600), half(ss(.78, .94, v)));
  return mix(o, half3(1.,.955,.890), half(ss(.90, 1., v)));
}
float glass(float h, float edge, float sheen, float shade) { return h * (1. + .30 * sheen - .42 * shade) + edge * (.07 + .60 * h) + sheen * .02; }
half3 surface(half3 c, float lit, float edge, float sheen, float shade, float gl, float glx, float glw) { return c * half(1. - .30 * shade * (1. - lit)); }
`);

export const DAY_SKSL = shader(`
const float BODY = 1.75, LIMB = .9, HALO = .42, PAGE = .80, SPEAK = .30, RIMLINE = 3.2, MIST = .10, GLINT = .75, SWELL = 1.3;
const half3 FLOWER = half3(.949,.404,.051), YOUNG = half3(.996,.72,.47), SHADOW = half3(.93,.70,.50), MOONSHADE = half3(.10,.20,.30);
half3 ramp(float h) {      // paper, cream, peach, #f7b581, #f8944d, #f2670d, and a deeper ember for the hottest line
  float v = 1. - exp(-h);
  half3 o = mix(half3(.969,.965,.949), half3(.992,.973,.941), half(ss(0., .10, v)));
  o = mix(o, half3(.984,.918,.835), half(ss(.06, .30, v)));
  o = mix(o, half3(.976,.780,.610), half(ss(.22, .52, v)));
  o = mix(o, half3(.973,.580,.302), half(ss(.42, .70, v)));
  o = mix(o, half3(.949,.404,.051), half(ss(.62, .86, v)));
  return mix(o, half3(.890,.330,.010), half(ss(.90, 1., v)));
}
float glass(float h, float edge, float sheen, float shade) { return h; }
half3 surface(half3 c, float lit, float edge, float sheen, float shade, float gl, float glx, float glw) {
  c *= mix(half3(1.), mix(half3(.945,.885,.82), half3(.93,.74,.55), half(lit)), half(shade));
  c = mix(c, half3(1.,.97,.92), half(sheen * (.30 + .12 * lit)));
  c = mix(c, half3(1.), half(edge * (.62 + .3 * lit)));
  c = mix(c, half3(1.), half(gl * glw * .9));
  return mix(c, half3(.973,.580,.302), half(gl * glx * .75));
}
`);
