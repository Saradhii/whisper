// Pure PCM helpers for the mic pipeline: decode the native module's base64
// chunks, measure them, and prepare an utterance for whisper. No React Native
// imports, so every function here runs under vitest.
//
// Levels are in dBFS (0 = full scale) rather than the old "RMS x 4, clamped to
// 0..1" amplitude. That scale is what made the previous detector unreadable:
// a phone's VOICE_RECOGNITION source is specified by the Android CDD at about
// -22 dBFS for a 90 dB SPL tone, so ordinary speech at arm's length lands
// around -45..-35 dBFS (an "amplitude" of 0.02..0.07) and a quiet room near
// -70 dBFS. The old fixed thresholds (speech > 0.05, "no audio" < 0.02) sat
// right on top of normal speech. In dB the numbers are legible and the
// detector can work relative to the room.
import { Buffer } from 'buffer';

/** The level reported for an empty or all-zero frame. */
export const SILENCE_DB = -100;

/**
 * Decode one base64 chunk of little-endian signed 16-bit PCM. An odd trailing
 * byte (never expected, but cheap to guard) is dropped.
 */
export function decodePcm16Base64(b64: string): Int16Array {
  const bytes = Buffer.from(b64, 'base64');
  const n = bytes.byteLength >> 1;
  const out = new Int16Array(n);
  // readInt16LE per sample is explicit about endianness and never depends on
  // the Buffer's offset into a shared pool being 2-byte aligned. At 16 kHz
  // that is 16k calls a second: negligible.
  for (let i = 0; i < n; i++) out[i] = bytes.readInt16LE(i * 2);
  return out;
}

export type FrameLevel = {
  /** RMS level in dBFS (SILENCE_DB for an empty / all-zero frame). */
  db: number;
  /** Largest absolute sample value, raw (0..32768). */
  maxAbs: number;
};

/** RMS level and peak sample of one frame. */
export function frameLevel(pcm: Int16Array): FrameLevel {
  let sumSq = 0;
  let maxAbs = 0;
  for (let i = 0; i < pcm.length; i++) {
    const v = pcm[i]!;
    sumSq += v * v;
    const a = v < 0 ? -v : v;
    if (a > maxAbs) maxAbs = a;
  }
  if (!pcm.length || sumSq === 0) return { db: SILENCE_DB, maxAbs };
  const rms = Math.sqrt(sumSq / pcm.length) / 32768;
  return { db: Math.max(SILENCE_DB, 20 * Math.log10(rms)), maxAbs };
}

/** Duration of `samples` at `sampleRate`, in ms. */
export function durationMs(samples: number, sampleRate: number): number {
  return (samples / sampleRate) * 1000;
}

/** Concatenate frames into one buffer. */
export function concatPcm(frames: readonly Int16Array[]): Int16Array {
  let total = 0;
  for (const f of frames) total += f.length;
  const out = new Int16Array(total);
  let at = 0;
  for (const f of frames) {
    out.set(f, at);
    at += f.length;
  }
  return out;
}

/**
 * Scale an utterance so its loudest sample sits near `targetPeak` of full
 * scale, never amplifying more than `maxGain`, never attenuating. Quiet
 * VOICE_RECOGNITION captures (no AGC, by spec) otherwise reach whisper at
 * -40 dBFS; whisper copes, but it copes better with a normal level, and this
 * costs one pass over the buffer. Returns the input unchanged when no gain
 * applies.
 */
export function normalizePeak(pcm: Int16Array, targetPeak = 0.7, maxGain = 12): Int16Array {
  let maxAbs = 0;
  for (let i = 0; i < pcm.length; i++) {
    const a = Math.abs(pcm[i]!);
    if (a > maxAbs) maxAbs = a;
  }
  if (maxAbs === 0) return pcm;
  const gain = Math.min(maxGain, (targetPeak * 32767) / maxAbs);
  if (gain <= 1.05) return pcm;
  const out = new Int16Array(pcm.length);
  for (let i = 0; i < pcm.length; i++) {
    const v = Math.round(pcm[i]! * gain);
    out[i] = v > 32767 ? 32767 : v < -32768 ? -32768 : v;
  }
  return out;
}

/**
 * Map a dBFS level onto 0..1 for the flower and the waveform: `floorDb` and below is
 * 0, `ceilDb` and above is 1, linear in dB in between (dB is already
 * perceptual, so no extra curve is needed).
 */
export function levelToUnit(db: number, floorDb = -65, ceilDb = -20): number {
  if (db <= floorDb) return 0;
  if (db >= ceilDb) return 1;
  return (db - floorDb) / (ceilDb - floorDb);
}
