import { describe, expect, it } from 'vitest';

import { parseDays, parseWhen, sayDay } from './when';

// Tuesday 22 December 2026, 14:10.
const NOW = new Date(2026, 11, 22, 14, 10);
const iso = (d: Date) => {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getMonth() + 1}/${d.getDate()} ${p(d.getHours())}:${p(d.getMinutes())}`;
};
const plan = (s: string) => {
  const w = parseWhen(s, NOW);
  return w && (w.hasTime ? iso(w.date) : iso(w.date).split(' ')[0]);
};
const alarm = (s: string) => {
  const w = parseWhen(s, NOW, 'alarm');
  return w && iso(w.date);
};

describe('parseWhen', () => {
  it.each([
    ['7am tomorrow', '12/23 07:00'],
    ['29th at 11:30', '12/29 11:30'],
    ['3pm on the 29th', '12/29 15:00'],
    ['the 5th', '1/5'],
    ['friday the 1st at 2pm', '1/1 14:00'],
    ['ten to nine tonight', '12/22 20:50'],
    ['10 to 9 tonight', '12/22 20:50'],
    ['20 to 8 tomorrow morning', '12/23 07:40'],
    ['twenty past six', '12/22 18:20'],
    ['5 past 8 tomorrow morning', '12/23 08:05'],
    ['twenty five past 7 am', '12/23 07:25'],
    ['half 5', '12/22 17:30'],
    ['half seven tomorrow', '12/23 07:30'],
    ['seven thirty tomorrow', '12/23 07:30'],
    ['six forty five pm', '12/22 18:45'],
    ['at seven tomorrow', '12/23 07:00'],
    ['at nine tonight', '12/22 21:00'],
    ['seven in the evening', '12/22 19:00'],
    ['11 at night', '12/22 23:00'],
    ['1830', '12/22 18:30'],
    ['730pm', '12/22 19:30'],
    ['in twenty five minutes', '12/22 14:35'],
    ['in 1h30', '12/22 15:40'],
    ['midnight tonight', '12/23 00:00'],
    ['3 to 4 pm tomorrow', '12/23 15:00'],
    ['9 to 10 pm', '12/22 21:00'],
    ['11 to 1pm tomorrow', '12/23 11:00'],
    ['10 to 11am friday', '12/25 10:00'],
    ['a week from friday', '1/1'],
    ['two weeks from tomorrow', '1/6'],
    ['christmas eve 6pm', '12/24 18:00'],
    ["new year's eve at 11pm", '12/31 23:00'],
    ['christmas', '12/25'],
    ['tomorrow at 9am', '12/23 09:00'],
    ['7 tomorrow morning', '12/23 07:00'],
    ['tomorrow morning at 7', '12/23 07:00'],
    ['6pm today', '12/22 18:00'],
    ['today at 6', '12/22 18:00'],
    ['tonight', '12/22 20:00'],
    ['tonight at 9', '12/22 21:00'],
    ['9 tonight', '12/22 21:00'],
    ['this evening', '12/22 18:00'],
    ['Friday at 1pm', '12/25 13:00'],
    ['friday 6pm', '12/25 18:00'],
    ['Thursday noon', '12/24 12:00'],
    ['noon on Thursday', '12/24 12:00'],
    ['next Tuesday 3pm', '12/29 15:00'],
    ['monday next week at 10', '12/28 10:00'],
    ['in 20 minutes', '12/22 14:30'],
    ['20 minutes from now', '12/22 14:30'],
    ['in an hour', '12/22 15:10'],
    ['in 1 hour', '12/22 15:10'],
    ['1 hour', '12/22 15:10'],
    ['in half an hour', '12/22 14:40'],
    ['in an hour and a half', '12/22 15:40'],
    ['in 1 hour and 30 minutes', '12/22 15:40'],
    ['in two hours', '12/22 16:10'],
    ['in a couple of hours', '12/22 16:10'],
    ['in 2 days at 5pm', '12/24 17:00'],
    ['25 December 8am', '12/25 08:00'],
    ['Dec 25 at 8:15 am', '12/25 08:15'],
    ['December 31st at 11:30 PM', '12/31 23:30'],
    ['3rd of January at noon', '1/3 12:00'],
    ['2026-12-25 18:30', '12/25 18:30'],
    ['2026-12-25T18:30:00', '12/25 18:30'],
    ['18:45', '12/22 18:45'],
    ['half past 7 in the evening', '12/22 19:30'],
    ['quarter to 5 pm', '12/22 16:45'],
    ['5 p.m.', '12/22 17:00'],
    ['tomorrow at five pm', '12/23 17:00'],
    ['3', '12/22 15:00'],
    ['at 9', '12/22 21:00'],
    ['11 tomorrow', '12/23 11:00'],
    ['tomorrow at 2', '12/23 14:00'],
    ['midnight', '12/23 00:00'],
    ['day after tomorrow at 10am', '12/24 10:00'],
  ])('%s', (said, want) => expect(plan(said)).toBe(want));

  it.each([
    ['tomorrow', '12/23'],
    ['on Friday', '12/25'],
    ['in 3 days', '12/25'],
    ['next week', '12/29'],
    ['25/12', '12/25'],
  ])('%s names a day but no time', (said, want) => expect(plan(said)).toBe(want));

  it.each([
    ['6:30', '12/23 06:30'],
    ['6:30 AM', '12/23 06:30'],
    ['5 am tomorrow', '12/23 05:00'],
    ['in 20min', '12/22 14:30'],
    ['5', '12/23 05:00'],
    ['7 tomorrow morning', '12/23 07:00'],
    ['4pm', '12/22 16:00'],
    ['in 20 minutes', '12/22 14:30'],
    ['6:30 tomorrow', '12/23 06:30'],
  ])('alarm: %s', (said, want) => expect(alarm(said)).toBe(want));

  it.each(['', 'soon', 'when I get home', 'Priya'])('does not guess at "%s"', (s) =>
    expect(parseWhen(s, NOW)).toBeNull());

  it('keeps the wall-clock time across a daylight-saving change', () => {
    const w = parseWhen('7am tomorrow', new Date(2026, 2, 7, 12))!;
    expect(w.date.getHours()).toBe(7);
  });
});

describe('parseDays', () => {
  const days = (s: string) => {
    const r = parseDays(s, NOW);
    return r && `${iso(r.from).split(' ')[0]}-${iso(r.to).split(' ')[0]}`;
  };
  it.each([
    ['today', '12/22-12/22'],
    ['tomorrow', '12/23-12/23'],
    ['this week', '12/22-12/27'],
    ['next week', '12/28-1/3'],
    ['weekend', '12/26-12/27'],
    ['Monday', '12/28-12/28'],
    ['this month', '12/22-12/31'],
    ['next month', '1/1-1/31'],
    ['2026-12-25', '12/25-12/25'],
    ['', '12/22-12/28'],
  ])('%s', (said, want) => expect(days(said)).toBe(want));
  it('gives up on words that are not days', () => expect(parseDays('Priya', NOW)).toBeNull());
});

it('says days the way people do', () => {
  expect(sayDay(new Date(2026, 11, 22, 23), NOW)).toBe('today');
  expect(sayDay(new Date(2026, 11, 23, 1), NOW)).toBe('tomorrow');
  expect(sayDay(new Date(2026, 11, 26), NOW)).toBe('Saturday');
  expect(sayDay(new Date(2027, 0, 9), NOW)).toContain('2027');
});

describe('words that do not settle a time', () => {
  it.each(['ten past', 'five minutes to midnight', 'one hour before noon', 'after lunch', 'in a bit'])('"%s" is asked about', (s) =>
    expect(plan(s)).toBeNull());
});
