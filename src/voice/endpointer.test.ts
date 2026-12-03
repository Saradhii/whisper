import { describe, expect, it } from 'vitest';

import { createEndpointer, DEFAULT_ENDPOINTER, type EndpointEvent } from './endpointer';

const RATE = 16000;
const FRAME_MS = 100;
const FRAME = (RATE * FRAME_MS) / 1000;

/** Pseudo-random noise frame whose RMS is about `db` dBFS (deterministic). */
let seed = 1;
function noiseAt(db: number, samples = FRAME): Int16Array {
  const rms = Math.pow(10, db / 20) * 32768;
  const out = new Int16Array(samples);
  for (let i = 0; i < samples; i++) {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    const u = seed / 0x7fffffff; // 0..1
    out[i] = Math.round((u * 2 - 1) * rms * Math.sqrt(3)); // uniform: rms = a/sqrt(3)
  }
  return out;
}

type Step = { db: number; ms: number };
const seg = (db: number, ms: number): Step => ({ db, ms });

/** Feed segments as 100 ms frames; return every non-null event. */
function feed(ep: ReturnType<typeof createEndpointer>, steps: Step[]): EndpointEvent[] {
  const events: EndpointEvent[] = [];
  for (const s of steps) {
    for (let t = 0; t < s.ms; t += FRAME_MS) {
      const e = ep.push(noiseAt(s.db));
      if (e) events.push(e);
    }
  }
  return events;
}

const types = (ev: EndpointEvent[]) => ev.map((e) => e.type);

describe('createEndpointer', () => {
  it('detects quiet phone-level speech in a quiet room (the on-device failure)', () => {
    // VOICE_RECOGNITION at arm's length: room ~ -70 dBFS, speech ~ -46 dBFS.
    // The old detector needed -38 dBFS and never fired here.
    const ep = createEndpointer();
    const ev = feed(ep, [seg(-70, 1000), seg(-46, 1200), seg(-70, 1000)]);
    expect(types(ev)).toEqual(['speech-start', 'utterance']);
    const u = ev[1] as Extract<EndpointEvent, { type: 'utterance' }>;
    expect(u.reason).toBe('silence');
    expect(u.voicedMs).toBeGreaterThanOrEqual(1100);
  });

  it('ends after the hangover, not before', () => {
    const ep = createEndpointer();
    feed(ep, [seg(-70, 1000), seg(-40, 600)]);
    const short = feed(ep, [seg(-70, DEFAULT_ENDPOINTER.hangoverMs - FRAME_MS)]);
    expect(short).toEqual([]);
    expect(ep.inSpeech()).toBe(true);
    const end = feed(ep, [seg(-70, FRAME_MS)]);
    expect(types(end)).toEqual(['utterance']);
  });

  it('keeps pre-roll before the onset and trims long trailing silence', () => {
    const ep = createEndpointer();
    const ev = feed(ep, [seg(-70, 2000), seg(-40, 1000), seg(-70, 1000)]);
    const u = ev.find((e) => e.type === 'utterance') as Extract<EndpointEvent, { type: 'utterance' }>;
    // ~400 ms pre-roll + 1000 ms speech + <= ~300 ms of kept tail.
    expect(u.durationMs).toBeGreaterThanOrEqual(1300);
    expect(u.durationMs).toBeLessThanOrEqual(1800);
    expect(u.pcm.length).toBe((u.durationMs / 1000) * RATE);
  });

  it('bridges short pauses between words', () => {
    const ep = createEndpointer();
    const ev = feed(ep, [
      seg(-70, 1000),
      seg(-42, 500),
      seg(-70, 400),
      seg(-42, 500),
      seg(-70, 300),
      seg(-42, 500),
      seg(-70, 1000),
    ]);
    expect(types(ev)).toEqual(['speech-start', 'utterance']);
  });

  it('ignores a click or tap shorter than the onset requirement', () => {
    const ep = createEndpointer();
    const ev = feed(ep, [seg(-70, 1000), seg(-20, 100), seg(-70, 2000)]);
    expect(ev).toEqual([]);
  });

  it('discards a started utterance with too little voiced audio', () => {
    const ep = createEndpointer({ minVoicedMs: 400 });
    const ev = feed(ep, [seg(-70, 1000), seg(-40, 200), seg(-70, 1000)]);
    expect(types(ev)).toEqual(['speech-start', 'discarded']);
  });

  it('adapts to a noisy room: steady noise is not speech, speech above it is', () => {
    const ep = createEndpointer();
    // A fan at -45 dBFS: louder than quiet speech in a quiet room.
    const ev = feed(ep, [seg(-45, 3000)]);
    expect(ev).toEqual([]);
    expect(ep.stats().floorDb).toBeGreaterThan(-48);
    const talk = feed(ep, [seg(-28, 1000), seg(-45, 1200)]);
    expect(types(talk)).toEqual(['speech-start', 'utterance']);
  });

  it('does not trigger on recorder hiss in a dead-quiet room', () => {
    const ep = createEndpointer();
    expect(feed(ep, [seg(-80, 5000), seg(-62, 2000)])).toEqual([]);
  });

  it('caps an utterance at maxUtteranceMs and learns the noise it was', () => {
    const ep = createEndpointer({ maxUtteranceMs: 3000 });
    feed(ep, [seg(-75, 1000)]);
    // A noise appears abruptly — indistinguishable from speech at first.
    const ev = feed(ep, [seg(-40, 4000)]);
    expect(types(ev)).toEqual(['speech-start', 'utterance']);
    expect((ev[1] as { reason: string }).reason).toBe('max');
    // The floor now sits at the noise, so the same noise no longer triggers.
    expect(feed(ep, [seg(-40, 3000)])).toEqual([]);
  });

  it('finalize() ends speech on demand and is a no-op when idle', () => {
    const ep = createEndpointer();
    expect(ep.finalize()).toBeNull();
    feed(ep, [seg(-70, 500), seg(-40, 800)]);
    const e = ep.finalize();
    expect(e?.type).toBe('utterance');
    expect((e as { reason: string }).reason).toBe('forced');
    expect(ep.inSpeech()).toBe(false);
  });

  it('reset() drops the utterance in progress but keeps the learned floor', () => {
    const ep = createEndpointer();
    feed(ep, [seg(-50, 2000)]);
    const floor = ep.stats().floorDb;
    feed(ep, [seg(-30, 500)]);
    expect(ep.inSpeech()).toBe(true);
    ep.reset();
    expect(ep.inSpeech()).toBe(false);
    expect(ep.stats().floorDb).toBeCloseTo(floor, 5);
    expect(ep.stats().listenedMs).toBe(0);
  });

  it('reports diagnostics: frames, peak and floor', () => {
    const ep = createEndpointer();
    feed(ep, [seg(-70, 1000), seg(-50, 100)]);
    const s = ep.stats();
    expect(s.frames).toBe(11);
    expect(s.peakDb).toBeCloseTo(-50, 0);
    expect(s.floorDb).toBeLessThan(-65);
    expect(s.onDb).toBeGreaterThanOrEqual(DEFAULT_ENDPOINTER.absOnDb);
  });

  it('handles odd frame sizes', () => {
    const ep = createEndpointer();
    const ev: EndpointEvent[] = [];
    const push = (db: number, ms: number, n: number) => {
      for (let t = 0; t < ms; t += (n / RATE) * 1000) {
        const e = ep.push(noiseAt(db, n));
        if (e) ev.push(e);
      }
    };
    push(-70, 1000, 640);
    push(-40, 1000, 640);
    push(-70, 1200, 640);
    expect(types(ev)).toEqual(['speech-start', 'utterance']);
    expect(ep.push(new Int16Array(0))).toBeNull();
  });
});
