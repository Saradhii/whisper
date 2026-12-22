// Turning the user's words for a time into a real one.
//
// The model is never asked to do date arithmetic: it passes on what the user
// said ("7am tomorrow", "in 20 minutes", "friday noon") and this works it out.
// That keeps clocks and date tables out of the prompt, and makes the answer
// the same every time. Pure, with `now` passed in.

export type When = {
  date: Date;
  /** The words named a time of day; false for "tomorrow" on its own. */
  hasTime: boolean;
  /** The words named a day; false for "7:30", which means the next 7:30. */
  hasDay: boolean;
};

/** What the time is for: "at 7" is a morning alarm but an evening dinner. */
export type Purpose = 'alarm' | 'plan';

const DAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const MONTHS = [
  'january', 'february', 'march', 'april', 'may', 'june',
  'july', 'august', 'september', 'october', 'november', 'december',
];

const ONES = ['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine'];
const TENS = ['twenty', 'thirty', 'forty', 'fifty'];
const WORDS: Record<string, number> = {
  a: 1, an: 1, ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15,
  sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19, sixty: 60, ninety: 90,
};
ONES.forEach((w, i) => (WORDS[w] = i + 1));
TENS.forEach((t, i) => {
  WORDS[t] = 20 + 10 * i;
  ONES.forEach((w, k) => (WORDS[`${t} ${w}`] = WORDS[`${t}-${w}`] = 21 + 10 * i + k));
});
/** Number words without "a", longest first so "twenty five" is not 20. */
const SPELLED = Object.keys(WORDS).filter((w) => w.length > 2).sort((x, y) => y.length - x.length).join('|');
const NUM = `(?:\\d+(?:\\.\\d+)?|${Object.keys(WORDS).sort((x, y) => y.length - x.length).join('|')})`;
/** A number in front of its unit: "20min", but "a minute" ("am" is no minute). */
const NUM_UNIT = `(?:(\\d+(?:\\.\\d+)?)\\s*|\\b(${Object.keys(WORDS).sort((x, y) => y.length - x.length).join('|')})\\s+)`;
const num = (s: string): number => WORDS[s] ?? Number(s);

const DAY = 'sun|mon|tues?|wed(?:nes)?|thur?s?|fri|sat(?:ur)?';
const DAY_RE = `(${DAY})(?:day)?`;
const TOMORROW = 'tom+or+ow|tmrw|tmr';
const MONTH =
  'jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?';
const MONTH_RE = `(${MONTH})`;

/** Days people call by name. */
const NAMED: [string, number, number][] = [
  ["(?:christmas|xmas) eve", 11, 24],
  ['(?:christmas|xmas)(?: day)?', 11, 25],
  ['boxing day', 11, 26],
  ["new year'?s? eve", 11, 31],
  ["new year'?s?(?: day)?", 0, 1],
  ["valentine'?s?(?: day)?", 1, 14],
  ['halloween', 9, 31],
];
const NAMED_RE = NAMED.map(([re]) => re).join('|');

const addDays = (d: Date, n: number): Date => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
const midnight = (d: Date): Date => addDays(d, 0);

/** Read a duration such as "1 hour and 30 minutes" as milliseconds. */
function duration(s: string): number | null {
  const t = s
    .replace(/\bhalf an hour\b|\bhalf hour\b/g, '30 minutes')
    .replace(new RegExp(`\\b(${NUM}) and a half hours?\\b`, 'g'), (_, n) => `${num(n) + 0.5} hours`)
    .replace(/\ban hour and a half\b|\bone hour and a half\b/g, '90 minutes')
    .replace(/\bcouple(?: of)?\b/g, '2')
    .replace(/\ba 2\b/g, '2');
  let ms = 0;
  let any = false;
  const parts = new RegExp(`${NUM_UNIT}(seconds?|secs?|s|minutes?|mins?|m|hours?|hrs?|h|days?|weeks?)\\b`, 'g');
  for (const [, digits, word, unit] of t.matchAll(parts)) {
    const u = { s: 1e3, m: 6e4, h: 36e5, d: 864e5, w: 6048e5 }[unit![0] as 's' | 'm' | 'h' | 'd' | 'w'];
    ms += num(digits ?? word!) * u;
    any = true;
  }
  return any ? ms : null;
}

/** The day the words name, or null. Returns the words with it removed. */
function readDay(s: string, now: Date): { day: Date | null; rest: string } {
  const today = midnight(now);
  const hit = (re: RegExp, day: (m: RegExpExecArray) => Date | null) => {
    const m = re.exec(s);
    const d = m && day(m);
    return d ? { day: d, rest: s.replace(m![0], ' ') } : null;
  };
  const nearest = (month: number, date: number, year?: string): Date | null => {
    if (date < 1 || date > 31 || month < 0 || month > 11) return null;
    const y = year ? (year.length === 2 ? 2000 + Number(year) : Number(year)) : now.getFullYear();
    const d = new Date(y, month, date);
    if (d.getMonth() !== month) return null; // 31 February
    return !year && d < today ? new Date(y + 1, month, date) : d;
  };
  /** Days from today to the next such day; 0 when it is today. */
  const weekday = (d: string) => (DAYS.findIndex((x) => x.startsWith(d.slice(0, 3))) - now.getDay() + 7) % 7;
  const monthOf = (m: string) => MONTHS.findIndex((x) => x.startsWith(m.slice(0, 3)));

  return (
    hit(/\b(\d{4})-(\d{1,2})-(\d{1,2})t?/, (m) => nearest(Number(m[2]) - 1, Number(m[3]), m[1])) ??
    hit(/\bday after tomorrow\b/, () => addDays(today, 2)) ??
    hit(new RegExp(`\\b(${NUM}) weeks? (?:from|after|on) (?:${DAY_RE}|(today|now)|${TOMORROW})\\b`), (m) =>
      addDays(today, 7 * num(m[1]!) + (m[2] ? weekday(m[2]) : m[3] ? 0 : 1))) ??
    hit(new RegExp(`\\b(?:${TOMORROW})\\b`), () => addDays(today, 1)) ??
    NAMED.reduce<ReturnType<typeof hit>>((d, [re, month, date]) =>
      d ?? hit(new RegExp(`\\b${re}\\b`), () => nearest(month, date)), null) ??
    hit(new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?(?: of)? ${MONTH_RE}\\b(?:,? (\\d{4}))?`), (m) =>
      nearest(monthOf(m[2]!), Number(m[1]), m[3])) ??
    hit(new RegExp(`\\b${MONTH_RE} (\\d{1,2})(?:st|nd|rd|th)?\\b(?!:)(?:,? (\\d{4}))?`), (m) =>
      nearest(monthOf(m[1]!), Number(m[2]), m[3])) ??
    hit(/\b(\d{1,2})[/.](\d{1,2})(?:[/.](\d{2,4}))?\b/, (m) => {
      // Day first, as most of the world writes it, unless that is impossible.
      const [a, b] = [Number(m[1]), Number(m[2])];
      return b > 12 ? nearest(a - 1, b, m[3]) : nearest(b - 1, a, m[3]);
    }) ??
    hit(/\b(?:on )?(?:the )?(\d{1,2})(?:st|nd|rd|th)\b/, (m) => {
      // The next month that has such a day and has not passed it.
      for (let i = 0; i < 3; i++) {
        const d = new Date(now.getFullYear(), now.getMonth() + i, Number(m[1]));
        if (d.getDate() === Number(m[1]) && d >= today) return d;
      }
      return null;
    }) ??
    hit(new RegExp(`\\b(next |this |coming |on )?${DAY_RE}\\b( next week)?`), (m) => {
      let ahead = weekday(m[2]!);
      // "next friday" said on a friday, or "friday next week", skips a week.
      if (m[1] === 'next ' && ahead === 0) ahead = 7;
      if (m[3]) ahead = ((now.getDay() + ahead + 6) % 7) - ((now.getDay() + 6) % 7) + 7;
      return addDays(today, ahead);
    }) ??
    hit(/\bnext week\b/, () => addDays(today, 7)) ??
    hit(/\b(?:today|tonight|this (?:morning|afternoon|evening))\b/, () => today) ?? { day: null, rest: s }
  );
}

type Clock = { h: number; m: number; /** am or pm was said or implied */ sure: boolean };

const PART: { re: RegExp; h: number; pm: boolean }[] = [
  { re: /\b(?:early )?morning\b/, h: 9, pm: false },
  { re: /\bafternoon\b/, h: 15, pm: true },
  { re: /\bevening\b/, h: 18, pm: true },
  { re: /\b(?:tonight|night)\b/, h: 20, pm: true },
];

const hhmm = (h: number, m: number): string => `${h}:${String(m).padStart(2, '0')}`;

/** Spoken clock times as digits: "ten to nine" → "8:50", "seven thirty" → "7:30". */
function digits(s: string): string {
  const before = (m: number, h: number) => hhmm((h + 11) % 12 || 12, 60 - m);
  const clock = (h: number) => h >= 1 && h <= 12;
  return s
    .replace(new RegExp(`\\bhalf(?: past)? (${NUM})\\b`), (_, h) => hhmm(num(h), 30))
    .replace(new RegExp(`\\b(?:a )?quarter (?:past|after) (${NUM})\\b`), (_, h) => hhmm(num(h), 15))
    .replace(new RegExp(`\\b(?:a )?quarter (?:to|before|till) (${NUM})\\b`), (_, h) => before(15, num(h)))
    .replace(new RegExp(`\\b(${NUM})(?: min(?:ute)?s?)? (?:past|after) (${NUM})\\b`), (all, m, h) =>
      clock(num(h)) && num(m) < 60 ? hhmm(num(h), num(m)) : all)
    // "ten to nine" is 8:50, but "10 to 11" and "from five to six" are spans.
    .replace(new RegExp(`(from |between )?\\b(${NUM})( min(?:ute)?s?)? (?:to|before|till) (${NUM})\\b`), (all, from, m, unit, h) => {
      const [a, b] = [num(m), num(h)];
      const minutes = unit || (!from && [5, 10, 20, 25].includes(a) && (/[a-z]/.test(m) || a >= b));
      return minutes && clock(b) && a < 60 ? before(a, b) : all;
    })
    // "9 to 10 pm" starts in the evening, "11 to 1 pm" in the morning.
    .replace(/\b(\d{1,2})((?::\d{2})?) ?(?:-|–|to|until|till) ?(\d{1,2})(?::\d{2})? ?([ap])m\b/, (_, a, min, b, half) => {
      const [x, y] = [Number(a) % 12, Number(b) % 12];
      return `${a}${min} ${x < y ? half : half === 'p' ? 'a' : 'p'}m`;
    })
    .replace(new RegExp(`\\b(${[...ONES, 'ten', 'eleven', 'twelve'].join('|')}) (${SPELLED})\\b`), (all, h, m) =>
      num(m) >= 10 && num(m) < 60 ? hhmm(num(h), num(m)) : all)
    .replace(/\b([01]\d|2[0-3])([0-5]\d)\b/, '$1:$2')
    .replace(/\b(\d)([0-5]\d)(?= ?[ap]m|$)/, '$1:$2')
    .replace(new RegExp(`\\b(${SPELLED})\\b`), (_, h) => String(num(h)));
}

function readClock(s: string): Clock | null {
  // "Five minutes to midnight", "ten past": not something to guess at.
  if (/\b(?:to|before|past|after)(?: (?:noon|midday|midnight)\b.*| ?)$/.test(s) && /\d|[a-z] (?:to|before|past)\b/.test(s)) return null;
  if (/\b(?:noon|midday)\b/.test(s)) return { h: 12, m: 0, sure: true };
  if (/\bmidnight\b/.test(s)) return { h: 0, m: 0, sure: true };
  const part = PART.find((p) => p.re.test(s));

  const m = /(?:^|[^\d.])(\d{1,2})(?:[:.](\d{2})|\s?h(\d{2})?)?(?::\d{2})?\s*(?:o'?clock)?\s*(?:([ap])m?(?![a-z]))?/.exec(digits(s));
  if (m) {
    let h = Number(m[1]);
    const min = Number(m[2] ?? m[3] ?? 0);
    if (h > 24 || min > 59) return null;
    if (m[4] === 'p' && h < 12) return { h: h + 12, m: min, sure: true };
    if (m[4] === 'a') return { h: h % 12, m: min, sure: true };
    if (h > 12 || h === 0) return { h: h % 24, m: min, sure: true };
    if (part) {
      // "12 at night" is midnight; "2 at night" is 2am; "9 at night" is 9pm.
      if (part.h === 20 && (h === 12 || h < 5)) return { h: h % 12, m: min, sure: true };
      return { h: part.pm && h < 12 ? h + 12 : h, m: min, sure: true };
    }
    return { h, m: min, sure: false };
  }
  return part ? { h: part.h, m: 0, sure: true } : null;
}

/** Work out when `words` means, or null if they do not name a time or a day. */
export function parseWhen(words: string, now: Date, purpose: Purpose = 'plan'): When | null {
  const s = words
    .toLowerCase()
    .replace(/’/g, "'")
    .replace(/[,\u202f\u00a0]/g, ' ')
    .replace(/\b([ap])\.m\.?/g, '$1m')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^(in |after |for )(\d+) ?h ?(\d{2})$/, '$1$2 hours $3 minutes');
  if (!s) return null;
  if (/^(?:right )?now$/.test(s)) return { date: new Date(now), hasTime: true, hasDay: true };

  // "in 20 minutes", "20 minutes from now", "2 hours". Not "in the morning".
  const rel = /^(?:in |after |for )?(.+?)(?: from now| later| time)?$/.exec(s);
  const ms = rel && !readDayWord(s) && !/\b(?:to|before|past)\b/.test(rel[1]!) ? duration(rel[1]!) : null;
  if (ms !== null && ms > 0) {
    const wholeDays = ms % 864e5 === 0 && !/hour|hr|min/.test(s);
    if (wholeDays) {
      const clock = readClock(s.replace(new RegExp(`(${NUM})\\s*(?:days?|weeks?)\\b`, 'g'), ' '));
      const d = addDays(now, ms / 864e5);
      if (clock) return { date: at(d, resolve(clock, purpose)), hasTime: true, hasDay: true };
      return { date: d, hasTime: false, hasDay: true };
    }
    return { date: new Date(+now + ms), hasTime: true, hasDay: true };
  }

  const { day, rest } = readDay(s, now);
  // The day's own words can carry the part of the day: "tonight", "this evening".
  const clock = readClock(day ? `${rest} ${/\b(?:tonight|this (?:morning|afternoon|evening))\b/.exec(s)?.[0] ?? ''}` : rest);
  if (!clock) return day ? { date: day, hasTime: false, hasDay: true } : null;

  if (day) {
    let d = at(day, resolve(clock, purpose));
    // "midnight tonight" is the end of today.
    if (d <= now && /\bmidnight\b/.test(s)) d = addDays(d, 1);
    // "at 5 today" said at noon is 17:00, whatever the default guess was.
    if (!clock.sure && +day === +midnight(now) && d <= now && clock.h < 12) {
      const later = at(day, { h: clock.h + 12, m: clock.m });
      if (later > now) d = later;
    }
    return { date: d, hasTime: true, hasDay: true };
  }

  // No day: the next time the clock shows this.
  const first = at(now, resolve(clock, purpose));
  if (first > now) return { date: first, hasTime: true, hasDay: false };
  if (!clock.sure && purpose === 'plan' && clock.h < 12) {
    const pm = at(now, { h: clock.h + 12, m: clock.m });
    if (pm > now && pm.getHours() < 22) return { date: pm, hasTime: true, hasDay: false };
  }
  return { date: at(addDays(now, 1), resolve(clock, purpose)), hasTime: true, hasDay: false };
}

const readDayWord = (s: string): boolean =>
  new RegExp(`\\b(?:today|tonight|${TOMORROW}|(?:${DAY})(?:day)?|${MONTH}|(?:on|by|before) (?:${NAMED_RE}))\\b`).test(s);

/** Guess morning or evening when nothing said which. */
function resolve(c: Clock, purpose: Purpose): { h: number; m: number } {
  if (c.sure || c.h === 12) return c;
  // An alarm is for waking up; anything else at 1 to 6 is in the afternoon.
  if (purpose === 'plan' && c.h >= 1 && c.h <= 6) return { h: c.h + 12, m: c.m };
  return c;
}

const at = (d: Date, c: { h: number; m: number }): Date =>
  new Date(d.getFullYear(), d.getMonth(), d.getDate(), c.h, c.m);

/** Work out which days "today", "this week" or "next monday" cover, inclusive. */
export function parseDays(words: string, now: Date): { from: Date; to: Date } | null {
  const s = words.toLowerCase().replace(/\s+/g, ' ').trim();
  const today = midnight(now);
  const toSunday = (7 - now.getDay()) % 7;
  if (!s || /\b(?:upcoming|soon|next (?:few|7|seven) days)\b/.test(s)) return { from: today, to: addDays(today, 6) };
  if (/\bnext week\b/.test(s) && !new RegExp(`(?:${DAY})day`).test(s.replace('next week', ''))) {
    return { from: addDays(today, toSunday + 1), to: addDays(today, toSunday + 7) };
  }
  if (/\bweekend\b/.test(s)) {
    const skip = /\bnext\b/.test(s) ? 7 : 0;
    // On a Sunday, "this weekend" is what is left of it.
    const sat = now.getDay() === 0 ? 0 : 6 - now.getDay();
    return { from: addDays(today, sat + skip), to: addDays(today, toSunday + skip) };
  }
  if (/\bweek\b/.test(s)) return { from: today, to: addDays(today, Math.max(toSunday, 1)) };
  if (/\bnext month\b/.test(s)) {
    return {
      from: new Date(now.getFullYear(), now.getMonth() + 1, 1),
      to: new Date(now.getFullYear(), now.getMonth() + 2, 0),
    };
  }
  if (/\bmonth\b/.test(s)) return { from: today, to: new Date(now.getFullYear(), now.getMonth() + 1, 0) };
  const { day } = readDay(s, now);
  return day && { from: day, to: day };
}

/** Whether `words` say anything about when. Used to catch made-up times. */
export function mentionsTime(words: string): boolean {
  const s = words.toLowerCase();
  return (
    /\d/.test(s) ||
    readDayWord(s) ||
    /\b(?:noon|midday|midnight|morning|afternoon|evening|night|weekend|now|soon|later|minutes?|mins?|hours?|days?|weeks?|months?)\b/.test(s) ||
    new RegExp(`\\b(?:at|for|by|to|past|half) (?:${SPELLED})\\b|\\b(?:${SPELLED}) ?(?:[ap]\\.?m\\b|o'?clock|(?:${SPELLED})\\b)`).test(s)
  );
}

// ---------------------------------------------------------------------------
// Saying it back

const time = (d: Date): string =>
  d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });

/** "today", "tomorrow", "Friday", then "Fri, 9 Jan" once that is ambiguous. */
export function sayDay(d: Date, now: Date): string {
  const days = Math.round((+midnight(d) - +midnight(now)) / 864e5);
  if (days === 0) return 'today';
  if (days === 1) return 'tomorrow';
  if (days > 1 && days < 7) return d.toLocaleDateString(undefined, { weekday: 'long' });
  return d.toLocaleDateString(undefined, {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    ...(d.getFullYear() !== now.getFullYear() ? { year: 'numeric' } : {}),
  });
}

export const sayTime = time;
export const sayWhen = (d: Date, now: Date): string => `${sayDay(d, now)} at ${time(d)}`;
