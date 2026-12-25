import { describe, expect, it } from 'vitest';

import { byDay, when } from './history';

const now = new Date(2026, 8, 26, 9, 30); // a Saturday morning
const at = (y: number, m: number, d: number, h = 12, min = 0) => new Date(y, m - 1, d, h, min).getTime();

describe('when a chat was', () => {
  it('is the clock today, the day this week, and the date before that', () => {
    expect(when(at(2026, 9, 26, 8, 5), now)).toBe('8:05 AM');
    expect(when(at(2026, 9, 25, 23, 59), now)).toBe('Fri');
    expect(when(at(2026, 9, 20), now)).toBe('Sun');
    expect(when(at(2026, 9, 19), now)).toBe('19 Sep');
    expect(when(at(2025, 12, 31), now)).toBe('31 Dec 2025');
  });

  it('takes a chat from the future for one from today', () => {
    // The clock was wrong when it was written, or is wrong now.
    expect(when(at(2026, 9, 27, 10, 0), now)).toBe('10:00 AM');
  });
});

describe('the headings of the menu', () => {
  it('go by calendar days, keep the order, and leave out what is empty', () => {
    const chats = [
      { id: 'a', updatedAt: at(2026, 9, 26, 0, 1) },
      { id: 'b', updatedAt: at(2026, 9, 25, 23, 59) },
      { id: 'c', updatedAt: at(2026, 9, 25, 0, 0) },
      { id: 'd', updatedAt: at(2026, 9, 24, 23, 59) },
      { id: 'e', updatedAt: at(2024, 1, 1) },
    ];
    expect(byDay(chats, now).map((s) => [s.title, s.data.map((c) => c.id).join('')])).toEqual([
      ['Today', 'a'],
      ['Yesterday', 'bc'],
      ['Earlier', 'de'],
    ]);
    expect(byDay(chats.slice(4), now).map((s) => s.title)).toEqual(['Earlier']);
    expect(byDay([], now)).toEqual([]);
  });
});
