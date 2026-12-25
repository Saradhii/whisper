import { describe, expect, it } from 'vitest';

import { GLOW_SKSL, GLOWS, glowUniforms, LIGHTS, PAGE, rgb, type GlowName } from './glow';

const names = Object.keys(GLOWS) as GlowName[];

describe('the light behind a screen', () => {
  it('fits the shader', () => {
    for (const name of names) {
      for (const scheme of ['light', 'dark'] as const) {
        expect(GLOWS[name].lights[scheme].length).toBeLessThanOrEqual(LIGHTS);
        const u = glowUniforms(name, scheme, '#f7f6f2', 411, 914);
        expect(u.uPlace).toHaveLength(4 * LIGHTS);
        expect(u.uColour).toHaveLength(4 * LIGHTS);
        for (const v of [u.uGround, u.uPlace, u.uColour, u.uGlass, u.uRib, u.uGlassStrength].flat()) expect(v).toSatisfy(Number.isFinite);
      }
    }
  });

  it('gives the shader every uniform it declares, and no other', () => {
    const declared = [...GLOW_SKSL.matchAll(/^uniform \w+ (\w+)/gm)].map((m) => m[1]);
    expect(Object.keys(glowUniforms('home', 'light', '#ffffff', 360, 780)).sort()).toEqual(declared.sort());
  });

  it('draws the page it was designed on as it was designed', () => {
    const u = glowUniforms('voice', 'light', '#ffffff', PAGE.width, PAGE.height);
    expect(u.uPlace.slice(0, 4)).toEqual(GLOWS.voice.lights.light[0]!.slice(0, 4));
    expect(u.uGlass).toEqual([120, 640]);
  });

  it('keeps its distance to the lower edge on a taller screen', () => {
    const [, y] = glowUniforms('home', 'light', '#ffffff', 360, 1000).uPlace;
    expect(1000 - y!).toBe(PAGE.height - GLOWS.home.lights.light[0]![1]);
  });

  it('moves up with the drawing when that starts lower', () => {
    const whole = glowUniforms('home', 'dark', '#1e1914', 400, 900);
    const part = glowUniforms('home', 'dark', '#1e1914', 400, 900, 300);
    expect(part.uPlace[1]).toBe(whole.uPlace[1]! - 300);
    expect(part.uGlass[0]).toBe(whole.uGlass[0]! - 300);
  });

  it('reads colours', () => {
    expect(rgb('#ff8000')).toEqual([1, 128 / 255, 0]);
  });
});
