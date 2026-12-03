import { Buffer } from 'buffer';
import { describe, expect, it } from 'vitest';

import {
  concatPcm,
  decodePcm16Base64,
  durationMs,
  frameLevel,
  levelToUnit,
  normalizePeak,
  SILENCE_DB,
} from './pcm';

function encode(samples: number[]): string {
  const b = Buffer.alloc(samples.length * 2);
  samples.forEach((s, i) => b.writeInt16LE(s, i * 2));
  return b.toString('base64');
}

/** A 1 kHz sine whose RMS is `db` dBFS. */
function sineAt(db: number, samples: number, rate = 16000): Int16Array {
  const amp = Math.pow(10, db / 20) * Math.SQRT2 * 32768;
  const out = new Int16Array(samples);
  for (let i = 0; i < samples; i++) out[i] = Math.round(amp * Math.sin((2 * Math.PI * 1000 * i) / rate));
  return out;
}

describe('decodePcm16Base64', () => {
  it('decodes little-endian signed 16-bit samples', () => {
    const src = [0, 1, -1, 32767, -32768, 1234, -4321];
    expect(Array.from(decodePcm16Base64(encode(src)))).toEqual(src);
  });

  it('drops an odd trailing byte', () => {
    const b = Buffer.from([0x01, 0x00, 0xff]);
    expect(Array.from(decodePcm16Base64(b.toString('base64')))).toEqual([1]);
  });

  it('returns an empty array for an empty chunk', () => {
    expect(decodePcm16Base64('').length).toBe(0);
  });
});

describe('frameLevel', () => {
  it('reports silence for an all-zero frame', () => {
    expect(frameLevel(new Int16Array(160))).toEqual({ db: SILENCE_DB, maxAbs: 0 });
    expect(frameLevel(new Int16Array(0)).db).toBe(SILENCE_DB);
  });

  it('measures RMS in dBFS', () => {
    expect(frameLevel(sineAt(-20, 1600)).db).toBeCloseTo(-20, 0);
    expect(frameLevel(sineAt(-50, 1600)).db).toBeCloseTo(-50, 0);
  });

  it('reports the peak magnitude, including the negative extreme', () => {
    expect(frameLevel(Int16Array.from([3, -32768, 5])).maxAbs).toBe(32768);
  });
});

describe('concatPcm / durationMs', () => {
  it('joins frames in order', () => {
    const out = concatPcm([Int16Array.from([1, 2]), new Int16Array(0), Int16Array.from([3])]);
    expect(Array.from(out)).toEqual([1, 2, 3]);
  });

  it('converts samples to ms', () => {
    expect(durationMs(1600, 16000)).toBe(100);
  });
});

describe('normalizePeak', () => {
  it('raises a quiet utterance toward the target peak, capped by maxGain', () => {
    const quiet = Int16Array.from([100, -200, 50]);
    const out = normalizePeak(quiet, 0.7, 12);
    expect(Array.from(out)).toEqual([1200, -2400, 600]);
  });

  it('lands the peak on the target when the cap allows', () => {
    const out = normalizePeak(Int16Array.from([0, 10000, -5000]), 0.7, 100);
    expect(Math.max(...Array.from(out).map(Math.abs))).toBe(Math.round(0.7 * 32767));
  });

  it('never attenuates and leaves silence alone', () => {
    const loud = Int16Array.from([30000, -30000]);
    expect(normalizePeak(loud)).toBe(loud);
    const zero = new Int16Array(4);
    expect(normalizePeak(zero)).toBe(zero);
  });
});

describe('levelToUnit', () => {
  it('maps dB linearly onto 0..1 between floor and ceiling', () => {
    expect(levelToUnit(-100)).toBe(0);
    expect(levelToUnit(-65)).toBe(0);
    expect(levelToUnit(-20)).toBe(1);
    expect(levelToUnit(0)).toBe(1);
    expect(levelToUnit(-42.5)).toBeCloseTo(0.5);
  });
});
