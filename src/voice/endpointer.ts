// Speech endpointing for live mode, as a pure state machine over PCM frames.
// The mic module feeds every frame it receives (any length); this decides when
// the user has started and finished an utterance and hands back the audio.
//
// Energy-based with an adaptive noise floor:
//  - Each frame's RMS level (dBFS) is compared with thresholds that sit a few
//    dB above the tracked floor, with an absolute minimum underneath so a
//    dead-quiet room does not trigger on the recorder's own hiss.
//  - The floor drops to a quieter frame quickly and rises slowly, and only
//    while nobody is speaking, so a sentence cannot raise its own bar.
//  - Speech starts once enough voiced audio accumulates inside a short window
//    (a door slam or a tap on the case is too short), and the audio from just
//    before the onset is kept (pre-roll) so the first syllable is not clipped.
//  - It ends after a hangover of trailing silence, or at a hard cap.
//  - An utterance with too little voiced audio is discarded, not transcribed.
//
// It replaces vadLogic.ts, which judged one 40 ms amplitude sample every
// 120 ms against thresholds in "RMS x 4" units. Polling missed most frames,
// and the absolute speech threshold (-38 dBFS) was above what a phone's
// VOICE_RECOGNITION source delivers for normal speech at arm's length.
import { concatPcm, durationMs, frameLevel, SILENCE_DB } from './pcm';

export type EndpointerConfig = {
  sampleRate: number;
  /** Speech needs a level above BOTH this and floor + onAboveFloorDb. */
  absOnDb: number;
  onAboveFloorDb: number;
  /** Inside speech, a frame counts as silence below BOTH this and
   *  floor + offAboveFloorDb (hysteresis: lower than the onset bar). */
  absOffDb: number;
  offAboveFloorDb: number;
  /** Voiced audio needed inside `onsetWindowMs` before speech starts. */
  minOnsetMs: number;
  onsetWindowMs: number;
  /** Trailing silence that ends an utterance. */
  hangoverMs: number;
  /** Hard cap on one utterance. */
  maxUtteranceMs: number;
  /** An utterance with less voiced audio than this is discarded. */
  minVoicedMs: number;
  /** Audio kept from before the onset. */
  preRollMs: number;
  /** Trailing silence kept on the emitted audio (the rest is trimmed). */
  keepTrailingMs: number;
  /** Starting floor before any frame has been seen. */
  initialFloorDb: number;
  /** The first audio after creation only calibrates the floor and can never
   *  start speech, so a session opened in a noisy room learns the room
   *  instead of taking it for a voice. */
  calibrationMs: number;
  /** How fast the floor may rise toward a louder (non-speech) frame. */
  floorRiseDbPerSec: number;
  /** The floor is clamped to this range. */
  floorMinDb: number;
  floorMaxDb: number;
};

export const DEFAULT_ENDPOINTER: EndpointerConfig = {
  sampleRate: 16000,
  absOnDb: -54,
  onAboveFloorDb: 9,
  absOffDb: -60,
  offAboveFloorDb: 5,
  minOnsetMs: 160,
  onsetWindowMs: 400,
  hangoverMs: 800,
  maxUtteranceMs: 20000,
  minVoicedMs: 250,
  preRollMs: 400,
  keepTrailingMs: 300,
  initialFloorDb: -65,
  calibrationMs: 300,
  floorRiseDbPerSec: 4,
  floorMinDb: -85,
  floorMaxDb: -30,
};

export type EndpointEvent =
  /** The user started talking. */
  | { type: 'speech-start' }
  /** A complete utterance. `reason` says what ended it. */
  | {
      type: 'utterance';
      pcm: Int16Array;
      voicedMs: number;
      durationMs: number;
      reason: 'silence' | 'max' | 'forced';
    }
  /** Speech started but was too short to be words (a cough, a click). */
  | { type: 'discarded'; voicedMs: number };

export type EndpointerStats = {
  /** Frames seen since creation. */
  frames: number;
  /** Level of the most recent frame (dBFS). */
  lastDb: number;
  /** Loudest frame since the last reset (dBFS). */
  peakDb: number;
  /** The tracked noise floor (dBFS). */
  floorDb: number;
  /** The level speech currently has to exceed (dBFS). */
  onDb: number;
  /** ms of audio seen since the last reset. */
  listenedMs: number;
};

export type Endpointer = {
  /** Feed one frame; returns an event when something happened. */
  push: (frame: Int16Array) => EndpointEvent | null;
  /** Force the current utterance to end now (e.g. the user tapped). */
  finalize: () => EndpointEvent | null;
  /** Drop any utterance in progress; keeps the learned floor. */
  reset: () => void;
  inSpeech: () => boolean;
  stats: () => EndpointerStats;
};

type Frame = { pcm: Int16Array; ms: number; db: number };

export function createEndpointer(overrides: Partial<EndpointerConfig> = {}): Endpointer {
  const cfg: EndpointerConfig = { ...DEFAULT_ENDPOINTER, ...overrides };
  const clampFloor = (db: number) => Math.min(cfg.floorMaxDb, Math.max(cfg.floorMinDb, db));

  let floor = clampFloor(cfg.initialFloorDb);
  let seenAny = false;
  let calibratedMs = 0;
  let frames = 0;
  let lastDb = SILENCE_DB;
  let peakDb = SILENCE_DB;
  let listenedMs = 0;

  // Idle state: a rolling pre-roll buffer and the onset window.
  let preRoll: Frame[] = [];
  let preRollMs = 0;
  let onset: { ms: number; voiced: boolean }[] = [];
  let onsetMs = 0;
  let onsetVoicedMs = 0;

  // Speech state.
  let speaking = false;
  let utter: Frame[] = [];
  let utterMs = 0;
  let voicedMs = 0;
  let silenceMs = 0;
  let quietestDb = 0;

  const onDb = () => Math.max(cfg.absOnDb, floor + cfg.onAboveFloorDb);
  const offDb = () => Math.max(cfg.absOffDb, floor + cfg.offAboveFloorDb);

  function clearIdle() {
    preRoll = [];
    preRollMs = 0;
    onset = [];
    onsetMs = 0;
    onsetVoicedMs = 0;
  }

  function clearSpeech() {
    speaking = false;
    utter = [];
    utterMs = 0;
    voicedMs = 0;
    silenceMs = 0;
    quietestDb = 0;
  }

  function trackFloor(db: number, ms: number) {
    if (!seenAny) {
      // The first frame is the best guess of the room there is; starting from
      // a constant instead would take seconds to walk to a noisy room.
      seenAny = true;
      floor = clampFloor(Math.min(db, cfg.floorMaxDb));
      return;
    }
    if (db < floor) {
      // Fast down: halve the distance each frame.
      floor = clampFloor(floor + (db - floor) * 0.5);
    } else {
      floor = clampFloor(Math.min(db, floor + (cfg.floorRiseDbPerSec * ms) / 1000));
    }
  }

  function finish(reason: 'silence' | 'max' | 'forced'): EndpointEvent {
    // Trim trailing silence beyond keepTrailingMs (it is only hangover).
    let trim = Math.max(0, silenceMs - cfg.keepTrailingMs);
    const kept = utter.slice();
    while (trim > 0 && kept.length > 1) {
      const last = kept[kept.length - 1]!;
      if (last.ms > trim) break;
      trim -= last.ms;
      kept.pop();
    }
    const voiced = voicedMs;
    // A turn that ran to the cap without a gap is often a steady noise the
    // floor had not learned yet (a fan switched on). Its quietest frame is the
    // best estimate of that noise, so the next turn starts above it.
    if (reason === 'max') floor = clampFloor(Math.max(floor, quietestDb));
    clearSpeech();
    clearIdle();
    if (voiced < cfg.minVoicedMs) return { type: 'discarded', voicedMs: voiced };
    let total = 0;
    for (const f of kept) total += f.ms;
    return {
      type: 'utterance',
      pcm: concatPcm(kept.map((f) => f.pcm)),
      voicedMs: voiced,
      durationMs: total,
      reason,
    };
  }

  return {
    push(pcm) {
      if (!pcm.length) return null;
      const ms = durationMs(pcm.length, cfg.sampleRate);
      const { db } = frameLevel(pcm);
      frames++;
      lastDb = db;
      listenedMs += ms;
      if (db > peakDb) peakDb = db;
      const frame: Frame = { pcm, ms, db };

      if (!speaking) {
        // Calibration frames set the floor to their minimum and are never
        // voiced; they still go into the pre-roll below.
        const calibrating = calibratedMs < cfg.calibrationMs;
        if (calibrating) {
          calibratedMs += ms;
          floor = seenAny ? clampFloor(Math.min(floor, db)) : clampFloor(db);
          seenAny = true;
        }
        const voiced = !calibrating && db > onDb();
        if (!voiced && !calibrating) trackFloor(db, ms);

        preRoll.push(frame);
        preRollMs += ms;
        while (preRoll.length > 1 && preRollMs - preRoll[0]!.ms >= cfg.preRollMs) {
          preRollMs -= preRoll.shift()!.ms;
        }

        onset.push({ ms, voiced });
        onsetMs += ms;
        if (voiced) onsetVoicedMs += ms;
        while (onset.length > 1 && onsetMs - onset[0]!.ms >= cfg.onsetWindowMs) {
          const old = onset.shift()!;
          onsetMs -= old.ms;
          if (old.voiced) onsetVoicedMs -= old.ms;
        }

        if (onsetVoicedMs >= cfg.minOnsetMs) {
          speaking = true;
          utter = preRoll.slice();
          utterMs = preRollMs;
          voicedMs = onsetVoicedMs;
          silenceMs = 0;
          // Since the onset only: the pre-roll is the room before the noise.
          quietestDb = db;
          clearIdle();
          return { type: 'speech-start' };
        }
        return null;
      }

      utter.push(frame);
      utterMs += ms;
      if (db < quietestDb) quietestDb = db;
      if (db >= offDb()) {
        silenceMs = 0;
        if (db > onDb()) voicedMs += ms;
      } else {
        silenceMs += ms;
      }
      if (silenceMs >= cfg.hangoverMs) return finish('silence');
      if (utterMs >= cfg.maxUtteranceMs) return finish('max');
      return null;
    },

    finalize() {
      return speaking ? finish('forced') : null;
    },

    reset() {
      clearSpeech();
      clearIdle();
      peakDb = SILENCE_DB;
      listenedMs = 0;
    },

    inSpeech: () => speaking,

    stats: () => ({ frames, lastDb, peakDb, floorDb: floor, onDb: onDb(), listenedMs }),
  };
}
