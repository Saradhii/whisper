import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createBackgroundGate } from './backgroundGate';

describe('createBackgroundGate', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  const make = () => {
    const calls: string[] = [];
    const gate = createBackgroundGate({
      graceMs: 1500,
      onPause: () => calls.push('pause'),
      onResume: () => calls.push('resume'),
    });
    return { gate, calls };
  };

  it('does not pause for its own permission request (the observed loop)', async () => {
    const { gate, calls } = make();
    // requestPermissions() on Android: the activity pauses and resumes while
    // the request is in flight, even when the permission is already granted.
    await gate.shielded(async () => {
      gate.change('background');
      await vi.advanceTimersByTimeAsync(3000);
      gate.change('active');
    });
    expect(calls).toEqual([]);
  });

  it('ignores a background shorter than the grace period', async () => {
    const { gate, calls } = make();
    gate.change('background');
    await vi.advanceTimersByTimeAsync(800);
    gate.change('active');
    await vi.advanceTimersByTimeAsync(5000);
    expect(calls).toEqual([]);
  });

  it('pauses once for a real background and resumes once on return', async () => {
    const { gate, calls } = make();
    gate.change('background');
    await vi.advanceTimersByTimeAsync(1600);
    gate.change('background');
    await vi.advanceTimersByTimeAsync(5000);
    gate.change('active');
    gate.change('active');
    expect(calls).toEqual(['pause', 'resume']);
  });

  it('never resumes without having paused', () => {
    const { gate, calls } = make();
    gate.change('active');
    expect(calls).toEqual([]);
  });

  it('does nothing after dispose', async () => {
    const { gate, calls } = make();
    gate.change('background');
    gate.dispose();
    await vi.advanceTimersByTimeAsync(5000);
    gate.change('active');
    expect(calls).toEqual([]);
  });
});
