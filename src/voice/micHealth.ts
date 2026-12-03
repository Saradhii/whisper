// Mic health, as a pure monitor: tells "the recorder delivers nothing" apart
// from "it delivers digital silence" and from a working stream. The old live
// screen collapsed all three into one caption ("Is another app using it?"),
// which was wrong for every case it covered. Time is passed in, so the whole
// thing is testable without a device.

export type MicHealth =
  /** Opened, waiting for the first frames. */
  | 'starting'
  /** Frames are arriving and carry real signal. */
  | 'ok'
  /** No frames at all since the mic was opened. */
  | 'no-frames'
  /** Frames arrive but are all zeros, or Android reports the capture as
   *  silenced (the audio policy gave the mic to someone else, the app is not
   *  in the foreground, or the privacy toggle blocks it). */
  | 'silenced'
  /** Frames stopped arriving after having started. */
  | 'stalled';

export type MicHealthConfig = {
  /** No frame within this long after opening is a failure. */
  firstFrameTimeoutMs: number;
  /** No frame for this long after frames had started is a stall. */
  stallMs: number;
  /** All-zero audio for this long, before any real signal, reads as
   *  silenced. Only before: once the mic has delivered signal, a later run of
   *  zeros may be a device noise gate in a quiet room, and mid-stream
   *  silencing is what the native silenced report is for. */
  zeroWindowMs: number;
  /** A sample magnitude at or below this counts as "zero". Real microphones
   *  never deliver a run of exact zeros: their own noise toggles the low bits. */
  zeroMaxAbs: number;
};

export const DEFAULT_MIC_HEALTH: MicHealthConfig = {
  firstFrameTimeoutMs: 2500,
  stallMs: 2000,
  zeroWindowMs: 2000,
  zeroMaxAbs: 2,
};

export type MicMonitor = {
  /** Record one received frame: its duration and its largest |sample|. */
  frame: (nowMs: number, durMs: number, maxAbs: number) => void;
  /** The native side reported the capture as silenced (true) or not. */
  nativeSilenced: (silenced: boolean) => void;
  assess: (nowMs: number) => MicHealth;
  frames: () => number;
  /** Frames per second over the life of the monitor. */
  fps: (nowMs: number) => number;
};

export function createMicMonitor(
  startedAtMs: number,
  overrides: Partial<MicHealthConfig> = {},
): MicMonitor {
  const cfg = { ...DEFAULT_MIC_HEALTH, ...overrides };
  let count = 0;
  let lastAt = -1;
  let zeroRunMs = 0;
  let everSignal = false;
  let silencedFlag = false;

  return {
    frame(nowMs, durMs, maxAbs) {
      count++;
      lastAt = nowMs;
      if (maxAbs > cfg.zeroMaxAbs) everSignal = true;
      zeroRunMs = everSignal ? 0 : zeroRunMs + durMs;
    },
    nativeSilenced(s) {
      silencedFlag = s;
    },
    assess(nowMs) {
      if (silencedFlag) return 'silenced';
      if (count === 0) {
        return nowMs - startedAtMs >= cfg.firstFrameTimeoutMs ? 'no-frames' : 'starting';
      }
      if (nowMs - lastAt >= cfg.stallMs) return 'stalled';
      if (zeroRunMs >= cfg.zeroWindowMs) return 'silenced';
      return 'ok';
    },
    frames: () => count,
    fps(nowMs) {
      const s = (nowMs - startedAtMs) / 1000;
      return s > 0 ? count / s : 0;
    },
  };
}
