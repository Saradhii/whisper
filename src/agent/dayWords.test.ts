import { describe, expect, it } from 'vitest';

import { isoDate, isoDay, resolveDayWord, setDayClock } from './toolDefs';

// Wednesday 2026-08-12, 01:30 local — the hour after midnight is where the
// date-table DST bug lived, so the resolver is pinned there too.
const WED = new Date(2026, 7, 12, 1, 30);
const r = (w: string) => {
  const d = resolveDayWord(w, WED);
  return d ? isoDate(d) : null;
};

describe('day words in date arguments', () => {
  it('resolves today and tomorrow', () => {
    expect(r('today')).toBe('2026-08-12');
    expect(r('Tonight')).toBe('2026-08-12');
    expect(r(' tomorrow ')).toBe('2026-08-13');
  });

  it('maps the seven weekday names onto exactly the seven days of the date table', () => {
    // today's own weekday is today; every other name is the next one ahead.
    expect(r('wednesday')).toBe('2026-08-12');
    expect(r('Thursday')).toBe('2026-08-13');
    expect(r('sunday')).toBe('2026-08-16');
    expect(r('tuesday')).toBe('2026-08-18');
    const seen = new Set(
      ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'].map(r),
    );
    expect(seen.size).toBe(7);
  });

  it('crosses a month boundary by date component', () => {
    expect(isoDate(resolveDayWord('tomorrow', new Date(2026, 7, 31, 23, 50))!)).toBe('2026-09-01');
  });

  it('is not a word it does not know', () => {
    expect(r('next week')).toBeNull();
    expect(r('2026-08-12')).toBeNull();
  });

  it('resolves through the schema against the pinned turn clock', () => {
    setDayClock(WED);
    try {
      const day = isoDay('day');
      expect(isoDate(day.parse('friday'))).toBe('2026-08-14');
      expect(isoDate(day.parse('2026-09-30'))).toBe('2026-09-30');
      // A table entry copied whole, as the real model did.
      expect(isoDate(day.parse('Friday 2026-08-14'))).toBe('2026-08-14');
      expect(() => day.parse('someday')).toThrow(/YYYY-MM-DD/);
    } finally {
      setDayClock(null);
    }
  });
});
