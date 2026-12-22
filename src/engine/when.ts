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

const WORDS: Record<string, number> = {
  a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8,
  nine: 9, ten: 10, eleven: 11, twelve: 12, fifteen: 15, twenty: 20, thirty: 30,
  'forty-five': 45, 'forty five': 45, forty: 40, fifty: 50, ninety: 90,
};
const NUM = `(?:\\d+(?:\\.\\d+)?|${Object.keys(WORDS).sort((x, y) => y.length - x.length).join('|')})`;
/** A number in front of its unit: "20min", but "a minute" ("am" is no minute). */
const NUM_UNIT = `(?:(\\d+(?:\\.\\d+)?)\\s*|\\b(${Object.keys(WORDS).sort((x, y) => y.length - x.length).join('|')})\\s+)`;
const num = (s: string): number => WORDS[s] ?? Number(s);

const DAY = 'sun|mon|tues?|wed(?:nes)?|thur?s?|fri|sat(?:ur)?';
const DAY_RE = `(${DAY})(?:day)?`;
const MONTH =
  'jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?';
const MONTH_RE = `(${MONTH})`;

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
  const monthOf = (m: string) => MONTHS.findIndex((x) => x.startsWith(m.slice(0, 3)));

  return (
    hit(/\b(\d{4})-(\d{1,2})-(\d{1,2})t?/, (m) => nearest(Number(m[2]) - 1, Number(m[3]), m[1])) ??
    hit(/\bday after tomorrow\b/, () => addDays(today, 2)) ??
    hit(/\b(?:tomorrow|tmrw|tmr)\b/, () => addDays(today, 1)) ??
    hit(new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?(?: of)? ${MONTH_RE}\\b(?:,? (\\d{4}))?`), (m) =>
      nearest(monthOf(m[2]!), Number(m[1]), m[3])) ??
    hit(new RegExp(`\\b${MONTH_RE} (\\d{1,2})(?:st|nd|rd|th)?\\b(?!:)(?:,? (\\d{4}))?`), (m) =>
      nearest(monthOf(m[1]!), Number(m[2]), m[3])) ??
    hit(/\b(\d{1,2})[/.](\d{1,2})(?:[/.](\d{2,4}))?\b/, (m) => {
      // Day first, as most of the world writes it, unless that is impossible.
      const [a, b] = [Number(m[1]), Number(m[2])];
      return b > 12 ? nearest(a - 1, b, m[3]) : nearest(b - 1, a, m[3]);
    }) ??
    hit(new RegExp(`\\b(next |this |coming |on )?${DAY_RE}\\b( next week)?`), (m) => {
      const i = DAYS.findIndex((d) => d.startsWith(m[2]!.slice(0, 3)));
      let ahead = (i - now.getDay() + 7) % 7;
      // "next friday" said on a friday, or "friday next week", skips a week.
      if (m[1] === 'next ' && ahead === 0) ahead = 7;
      if (m[3]) ahead = ((i + 6) % 7) - ((now.getDay() + 6) % 7) + 7;
      return addDays(today, ahead);
    }) ??
    hit(/\bnext week\b/, () => addDays(today, 7)) ??
    hit(/\b(?:today|tonight|this (?:morning|afternoon|evening))\b/, () => today) ??
    hit(/\bon the (\d{1,2})(?:st|nd|rd|th)\b/, (m) => {
      const d = new Date(now.getFullYear(), now.getMonth(), Number(m[1]));
      return d < today ? new Date(now.getFullYear(), now.getMonth() + 1, Number(m[1])) : d;
    }) ?? { day: null, rest: s }
  );
}

type Clock = { h: number; m: number; /** am or pm was said or implied */ sure: boolean };

const PART: { re: RegExp; h: number; pm: boolean }[] = [
  { re: /\b(?:early )?morning\b/, h: 9, pm: false },
  { re: /\bafternoon\b/, h: 15, pm: true },
  { re: /\bevening\b/, h: 18, pm: true },
  { re: /\b(?:tonight|night)\b/, h: 20, pm: true },
];

function readClock(s: string): Clock | null {
  if (/\b(?:noon|midday)\b/.test(s)) return { h: 12, m: 0, sure: true };
  if (/\bmidnight\b/.test(s)) return { h: 0, m: 0, sure: true };
  const part = PART.find((p) => p.re.test(s));

  const spoken = s
    .replace(new RegExp(`\\bhalf past (${NUM})\\b`), (_, h) => `${num(h)}:30`)
    .replace(new RegExp(`\\b(?:a )?quarter past (${NUM})\\b`), (_, h) => `${num(h)}:15`)
    .replace(new RegExp(`\\b(?:a )?quarter to (${NUM})\\b`), (_, h) => `${(num(h) + 11) % 12 || 12}:45`)
    .replace(new RegExp(`\\b(?:at |by )?(${Object.keys(WORDS).filter((w) => w.length > 2).join('|')})(?= o'?clock| ?[ap]\\.?m|$)`), (_, h) =>
      String(num(h)));

  const m = /(?:^|[^\d.])(\d{1,2})(?:[:.](\d{2})|\s?h(\d{2})?)?(?::\d{2})?\s*(?:o'?clock)?\s*([ap])?\.?(?:m\b)?/.exec(spoken);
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
    .replace(/[,\u202f\u00a0]/g, ' ')
    .replace(/\b([ap])\.m\.?/g, '$1m')
    .replace(/\s+/g, ' ')
    .trim();
  if (!s) return null;
  if (/^(?:right )?now$/.test(s)) return { date: new Date(now), hasTime: true, hasDay: true };

  // "in 20 minutes", "20 minutes from now", "2 hours". Not "in the morning".
  const rel = /^(?:in |after |for )?(.+?)(?: from now| later| time)?$/.exec(s);
  const ms = rel && !readDayWord(s) ? duration(rel[1]!) : null;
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
  new RegExp(`\\b(?:today|tonight|tomorrow|(?:${DAY})(?:day)?|${MONTH})\\b`).test(s);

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
    new RegExp(`\\b(?:at|for|by|to|past) (?:${Object.keys(WORDS).filter((w) => w.length > 2).join('|')})\\b`).test(s)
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
