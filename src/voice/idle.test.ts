import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { whenIdle } from './idle';

// No native module here, as on iOS: these run on the JavaScript timers.
vi.mock('@/src/engine/keepAlive', () => ({ setBackgroundTimer: () => false, clearBackgroundTimer: () => {} }));

describe('whenIdle', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('frees once, a while after the last use', () => {
    const free = vi.fn();
    const idle = whenIdle('a', 1000, free);
    idle.busy();
    vi.advanceTimersByTime(5000);
    expect(free).not.toHaveBeenCalled(); // never said to be done
    idle.done();
    vi.advanceTimersByTime(999);
    expect(free).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(free).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(60_000);
    expect(free).toHaveBeenCalledTimes(1);
  });

  it('starts over when it is used again', () => {
    const free = vi.fn();
    const idle = whenIdle('b', 1000, free);
    idle.done();
    vi.advanceTimersByTime(900);
    idle.busy();
    vi.advanceTimersByTime(5000);
    expect(free).not.toHaveBeenCalled();
    idle.done();
    idle.done(); // twice is once
    vi.advanceTimersByTime(1000);
    expect(free).toHaveBeenCalledTimes(1);
  });

  it('waits for a use that is still going on, such as a voice playing', () => {
    const free = vi.fn();
    whenIdle('c', 1000, free).done(30_000);
    vi.advanceTimersByTime(30_999);
    expect(free).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(free).toHaveBeenCalledTimes(1);
  });

  it('keeps the voice and the recogniser apart', () => {
    const voice = vi.fn();
    const ears = vi.fn();
    const a = whenIdle('voice', 1000, voice);
    const b = whenIdle('ears', 1000, ears);
    a.done();
    b.done();
    a.busy();
    vi.advanceTimersByTime(1000);
    expect(voice).not.toHaveBeenCalled();
    expect(ears).toHaveBeenCalledTimes(1);
  });
});
