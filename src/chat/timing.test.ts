import { describe, expect, it } from 'vitest';

import { elapsedLabel, formatClock, formatDuration, replyMeta } from './timing';

describe('formatDuration', () => {
  it('shows tenths under ten seconds', () => {
    expect(formatDuration(0)).toBe('0.0s');
    expect(formatDuration(420)).toBe('0.4s');
    expect(formatDuration(3100)).toBe('3.1s');
    expect(formatDuration(9940)).toBe('9.9s');
  });

  it('switches tier after rounding, not before', () => {
    expect(formatDuration(9960)).toBe('10s');
    expect(formatDuration(59_600)).toBe('1m 0s');
    expect(formatDuration(3_599_600)).toBe('1h 0m');
  });

  it('shows whole seconds under a minute', () => {
    expect(formatDuration(10_000)).toBe('10s');
    expect(formatDuration(42_300)).toBe('42s');
    expect(formatDuration(59_400)).toBe('59s');
  });

  it('shows minutes and seconds under an hour', () => {
    expect(formatDuration(60_000)).toBe('1m 0s');
    expect(formatDuration(62_000)).toBe('1m 2s');
    expect(formatDuration(59 * 60_000 + 59_000)).toBe('59m 59s');
  });

  it('shows hours and minutes from an hour', () => {
    expect(formatDuration(3_600_000)).toBe('1h 0m');
    expect(formatDuration(3_600_000 + 3 * 60_000 + 40_000)).toBe('1h 3m');
  });

  it('returns empty for nonsense', () => {
    expect(formatDuration(-1)).toBe('');
    expect(formatDuration(Number.NaN)).toBe('');
    expect(formatDuration(Number.POSITIVE_INFINITY)).toBe('');
  });
});

describe('formatClock', () => {
  const at = (h: number, m: number) => new Date(2026, 0, 5, h, m).getTime();
  it('formats a 12-hour clock with AM/PM', () => {
    expect(formatClock(at(13, 3))).toBe('1:03 PM');
    expect(formatClock(at(0, 0))).toBe('12:00 AM');
    expect(formatClock(at(12, 30))).toBe('12:30 PM');
    expect(formatClock(at(9, 45))).toBe('9:45 AM');
    expect(formatClock(at(23, 59))).toBe('11:59 PM');
  });
  it('returns empty for a missing timestamp', () => {
    expect(formatClock(Number.NaN)).toBe('');
  });
});

describe('replyMeta', () => {
  const start = new Date(2026, 0, 5, 13, 3, 50).getTime();
  it('joins clock, total and time to first word', () => {
    expect(replyMeta({ start, firstToken: start + 3100, end: start + 12_400 })).toBe(
      '1:04 PM · 12s · first word 3.1s',
    );
    expect(replyMeta({ start, firstToken: start + 3100, end: start + 9_400 })).toBe(
      '1:03 PM · 9.4s · first word 3.1s',
    );
  });

  it('marks a stopped reply and still shows its duration', () => {
    expect(replyMeta({ start, firstToken: start + 1000, end: start + 4000, stopped: true })).toBe(
      '1:03 PM · 4.0s · first word 1.0s · stopped',
    );
  });

  it('omits first word when no token arrived or it equals the total', () => {
    expect(replyMeta({ start, end: start + 2000 })).toBe('1:03 PM · 2.0s');
    expect(replyMeta({ start, firstToken: start + 2000, end: start + 2010 })).toBe(
      '1:03 PM · 2.0s',
    );
  });

  it('is empty for old messages without timing', () => {
    expect(replyMeta(undefined)).toBe('');
    expect(replyMeta({ start })).toBe('');
  });
});

describe('elapsedLabel', () => {
  it('never goes negative', () => {
    expect(elapsedLabel(1000, 500)).toBe('0.0s');
    expect(elapsedLabel(0, 65_000)).toBe('1m 5s');
  });
});
