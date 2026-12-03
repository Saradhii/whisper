import { describe, expect, it } from 'vitest';

import { createMicMonitor, DEFAULT_MIC_HEALTH } from './micHealth';

describe('createMicMonitor', () => {
  it('is starting until the first-frame timeout, then no-frames', () => {
    const m = createMicMonitor(1000);
    expect(m.assess(1000)).toBe('starting');
    expect(m.assess(1000 + DEFAULT_MIC_HEALTH.firstFrameTimeoutMs - 1)).toBe('starting');
    expect(m.assess(1000 + DEFAULT_MIC_HEALTH.firstFrameTimeoutMs)).toBe('no-frames');
  });

  it('is ok once frames with real signal arrive', () => {
    const m = createMicMonitor(0);
    for (let t = 100; t <= 1000; t += 100) m.frame(t, 100, 40);
    expect(m.assess(1000)).toBe('ok');
    expect(m.frames()).toBe(10);
    expect(m.fps(1000)).toBe(10);
  });

  it('reads a stream of all-zero frames from the start as silenced', () => {
    const m = createMicMonitor(0);
    for (let t = 100; t <= 1900; t += 100) m.frame(t, 100, 0);
    expect(m.assess(1900)).toBe('ok'); // 1.9 s: not yet
    m.frame(2000, 100, 1);
    expect(m.assess(2000)).toBe('silenced');
    m.frame(2100, 100, 300); // signal arrives
    expect(m.assess(2100)).toBe('ok');
  });

  it('does not call zeros silenced once real signal has been seen (noise gates)', () => {
    const m = createMicMonitor(0);
    m.frame(100, 100, 400);
    for (let t = 200; t <= 5000; t += 100) m.frame(t, 100, 0);
    expect(m.assess(5000)).toBe('ok');
  });

  it('honours the native silenced report', () => {
    const m = createMicMonitor(0);
    m.frame(100, 100, 500);
    m.nativeSilenced(true);
    expect(m.assess(200)).toBe('silenced');
    m.nativeSilenced(false);
    expect(m.assess(200)).toBe('ok');
  });

  it('detects a stream that stops after it started', () => {
    const m = createMicMonitor(0);
    m.frame(100, 100, 500);
    expect(m.assess(100 + DEFAULT_MIC_HEALTH.stallMs - 1)).toBe('ok');
    expect(m.assess(100 + DEFAULT_MIC_HEALTH.stallMs)).toBe('stalled');
  });
});
