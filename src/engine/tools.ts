// What the assistant can do on the phone: the catalog the model sees, and the
// checking and wording around each call. Pure; device.ts does the doing.
//
// Three rules keep this fast and dependable:
//   - The model passes on the user's words. Times, days and people are worked
//     out in code (when.ts, device.ts), never by the model.
//   - Descriptions are as short as they can be without costing accuracy: the
//     catalog is read by the model before the first message of every launch.
//   - An action answers for itself. "Alarm set for 7:00 AM tomorrow" is known
//     the moment it happens, so nobody waits for the model to say it.
import type { ToolArgs, ToolSpec } from './format';
import { mentionsTime, parseDays, parseWhen, sayDay, sayTime, sayWhen, type Purpose } from './when';

/** Something is missing or unclear: put this to the user instead of acting. */
export class AskUser extends Error {}

export type MediaKind = 'photo' | 'video' | 'audio';

/** What each tool needs once its arguments have been checked. */
export type Inputs = {
  set_alarm: { at: Date; label?: string };
  set_reminder: { text: string; at: Date };
  create_event: { title: string; at: Date; allDay: boolean; place?: string };
  list_events: { from: Date; to: Date };
  find_contact: { name: string };
  call: { to: string };
  send_sms: { to: string; text: string };
  send_email: { to: string; subject: string; body: string };
  open_maps: { place: string };
  open_url: { url: string };
  web_search: { query: string };
  read_page: { url: string };
  get_battery: Record<string, never>;
  read_clipboard: Record<string, never>;
  copy_text: { text: string };
  set_brightness: { percent: number };
  set_torch: { on: boolean };
  get_location: Record<string, never>;
  find_media: { query: string; kind: MediaKind };
};
export type ToolName = keyof Inputs;

/**
 * What a tool came back with. With `say`, that is the whole answer and the
 * model is not asked again; without it the model reads `result` and replies.
 */
export type Outcome = { result: string; say?: string };

/** The phone side: one function per tool. */
export type Device = { [K in ToolName]: (input: Inputs[K]) => Promise<Outcome> };

type Tool<K extends ToolName> = {
  description: string;
  params: ToolSpec['params'];
  /** Changes something or opens another app, as opposed to looking it up. */
  acts: boolean;
  /** Ask before doing it. */
  confirm?: boolean;
  /** Check the arguments and turn them into what the device needs. */
  prepare(args: ToolArgs, now: Date, heard: string): Inputs[K];
  /** What the chip in the chat says. */
  label(input: Inputs[K], now: Date): string;
};

const text = (a: ToolArgs, key: string): string => String(a[key] ?? '').trim();

const need = (a: ToolArgs, key: string, question: string): string => {
  const v = text(a, key);
  if (!v) throw new AskUser(question);
  return v;
};

// `heard` is what was said lately in this chat. A small model would rather make
// up a time or an address than ask for one, and an alarm at an invented hour is
// worse than a question, so anything of that kind has to have been said.

function time(a: ToolArgs, now: Date, heard: string, purpose: Purpose, question: string): Date {
  if (!mentionsTime(heard)) throw new AskUser(question);
  let w = parseWhen(text(a, 'when'), now, purpose);
  // "Noon" said after noon is tomorrow's, but the model likes to add a "today".
  const today = /\b(?:today|tonight|this (?:morning|afternoon|evening))\b/gi;
  if (w?.hasTime && w.date < now && heard.search(today) < 0) {
    w = parseWhen(text(a, 'when').replace(today, ''), now, purpose);
  }
  // "now" is what the model fills in when the user gave no time.
  if (!w?.hasTime || +w.date === +now) throw new AskUser(question);
  if (w.date <= now) throw new AskUser(`That time, ${sayWhen(w.date, now)}, has already passed. What time should I use?`);
  return w.date;
}

const url = (a: ToolArgs): string => {
  const v = need(a, 'url', 'Which website?').replace(/\s+/g, '');
  const full = /^[a-z][\w+.-]*:/i.test(v) ? v : `https://${v}`;
  if (!/^https?:\/\/[^/]+\.[^/]+/i.test(full)) throw new AskUser(`“${v}” doesn't look like a web address. Which website?`);
  return full;
};

const short = (s: string, n = 40): string => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);
const WHEN = { type: 'string', description: "the user's words, like '7am tomorrow' or 'in 20 minutes'" } as const;
const str = (description?: string, optional?: boolean) =>
  ({ type: 'string', ...(description ? { description } : {}), ...(optional ? { optional } : {}) }) as const;

export const TOOLS: { [K in ToolName]: Tool<K> } = {
  set_alarm: {
    description: 'Set an alarm.',
    params: { when: WHEN, label: str('only if the user names it', true) },
    acts: true,
    confirm: true,
    prepare: (a, now, heard) => {
      const at = time(a, now, heard, 'alarm', 'What time should I set the alarm for?');
      if (+at - +now > 24 * 3600_000) {
        // Clock apps take an hour and a minute, not a date.
        throw new AskUser(
          `Alarms can only be set up to 24 hours ahead. Should I set a reminder for ${sayWhen(at, now)} instead?`,
        );
      }
      return { at, ...(text(a, 'label') ? { label: text(a, 'label') } : {}) };
    },
    label: (i, now) => `Set alarm · ${sayWhen(i.at, now)}`,
  },
  set_reminder: {
    description: 'Remind the user of something at a time.',
    params: { text: str('what to remind them of'), when: WHEN },
    acts: true,
    confirm: true,
    prepare: (a, now, heard) => ({
      text: need(a, 'text', 'What should I remind you about?'),
      at: time(a, now, heard, 'plan', 'When should I remind you?'),
    }),
    label: (i, now) => `Remind “${short(i.text)}” · ${sayWhen(i.at, now)}`,
  },
  create_event: {
    description: 'Add an event or appointment to the calendar.',
    params: { title: str(), when: WHEN, place: str(undefined, true) },
    acts: true,
    confirm: true,
    prepare: (a, now, heard) => {
      const w = mentionsTime(heard) ? parseWhen(text(a, 'when'), now) : null;
      if (!w) throw new AskUser('When is it?');
      return {
        title: need(a, 'title', 'What should I call the event?'),
        at: w.date,
        allDay: !w.hasTime,
        ...(text(a, 'place') ? { place: text(a, 'place') } : {}),
      };
    },
    label: (i, now) => `Create “${short(i.title)}” · ${i.allDay ? sayDay(i.at, now) : sayWhen(i.at, now)}`,
  },
  list_events: {
    description: "Read the user's calendar: plans, schedule, free time.",
    params: { day: str("the user's words, like 'tomorrow', 'friday' or 'this week'") },
    acts: false,
    prepare: (a, now) => {
      const r = parseDays(text(a, 'day'), now);
      if (!r) throw new AskUser('Which day should I look at?');
      return r;
    },
    label: (i, now) =>
      +i.from === +i.to
        ? `Read calendar · ${sayDay(i.from, now)}`
        : `Read calendar · ${sayDay(i.from, now)} to ${sayDay(i.to, now)}`,
  },
  find_contact: {
    description: "Tell the user someone's phone number or email.",
    params: { name: str() },
    acts: false,
    prepare: (a) => ({ name: need(a, 'name', 'Who should I look for?') }),
    label: (i) => `Look up “${short(i.name)}”`,
  },
  call: {
    description: 'Call someone by name or number.',
    params: { to: str("the user's words, like 'mom'") },
    acts: true,
    prepare: (a) => ({ to: need(a, 'to', 'Who should I call?') }),
    label: (i) => `Call ${short(i.to)}`,
  },
  send_sms: {
    description: 'Text someone by name or number.',
    params: { to: str(), text: str('the message') },
    acts: true,
    prepare: (a) => ({ to: need(a, 'to', 'Who should I text?'), text: need(a, 'text', 'What should it say?') }),
    label: (i) => `Text ${short(i.to)}`,
  },
  send_email: {
    description: 'Email someone by name or address.',
    params: { to: str(), subject: str(), body: str() },
    acts: true,
    prepare: (a, _now, heard) => {
      const [to, subject, body] = [text(a, 'to'), text(a, 'subject'), text(a, 'body')];
      const madeUp = to.includes('@') && !heard.toLowerCase().includes(to.toLowerCase());
      if (!to || madeUp) {
        // The writing is done, so show it: often that is all that was asked for.
        const draft = [subject && `**${subject}**`, body].filter(Boolean).join('\n\n');
        throw new AskUser(draft ? `${draft}\n\nWho should I send it to?` : 'Who should I email?');
      }
      return { to, subject, body };
    },
    label: (i) => `Email ${short(i.to)}`,
  },
  open_maps: {
    description: 'Show a place, nearby places or directions in maps.',
    params: { place: str() },
    acts: true,
    prepare: (a) => ({ place: need(a, 'place', 'Where to?') }),
    label: (i) => `Open maps · ${short(i.place)}`,
  },
  open_url: {
    description: 'Open a website.',
    params: { url: str() },
    acts: true,
    prepare: (a) => ({ url: url(a) }),
    label: (i) => `Open ${short(i.url.replace(/^https?:\/\/(www\.)?/, ''))}`,
  },
  web_search: {
    description: 'Search the web for things that change: news, weather, prices, scores, opening hours.',
    params: { query: str() },
    acts: false,
    prepare: (a) => ({ query: need(a, 'query', 'What should I search for?') }),
    label: (i) => `Search the web · ${short(i.query)}`,
  },
  read_page: {
    description: 'Read a web page.',
    params: { url: str() },
    acts: false,
    prepare: (a) => ({ url: url(a) }),
    label: (i) => `Read ${short(i.url.replace(/^https?:\/\/(www\.)?/, ''))}`,
  },
  get_battery: {
    description: 'Battery level and charging state.',
    params: {},
    acts: false,
    prepare: () => ({}),
    label: () => 'Check battery',
  },
  read_clipboard: {
    description: 'Read what the user copied.',
    params: {},
    acts: false,
    prepare: () => ({}),
    label: () => 'Read clipboard',
  },
  copy_text: {
    description: 'Copy text to the clipboard.',
    params: { text: str() },
    acts: true,
    prepare: (a) => ({ text: need(a, 'text', 'What should I copy?') }),
    label: (i) => `Copy “${short(i.text)}”`,
  },
  set_brightness: {
    description: 'Set screen brightness.',
    params: { percent: { type: 'integer' } },
    acts: true,
    prepare: (a) => {
      const n = Number.parseFloat(text(a, 'percent'));
      if (!Number.isFinite(n)) throw new AskUser('How bright, from 0 to 100?');
      return { percent: Math.max(0, Math.min(100, Math.round(n))) };
    },
    label: (i) => `Set brightness to ${i.percent}%`,
  },
  set_torch: {
    description: 'Turn the flashlight (torch) on or off.',
    params: { on: { type: 'boolean' } },
    acts: true,
    prepare: (a) => ({ on: !/^(?:false|off|no|0)$/i.test(text(a, 'on')) }),
    label: (i) => (i.on ? 'Turn on the torch' : 'Turn off the torch'),
  },
  get_location: {
    description: 'Where the phone is now.',
    params: {},
    acts: false,
    prepare: () => ({}),
    label: () => 'Get location',
  },
  find_media: {
    description: 'Find photos, videos or audio on the phone.',
    params: { kind: { type: 'string', enum: ['photo', 'video', 'audio'] }, query: str('words in the file name', true) },
    acts: false,
    prepare: (a) => ({
      query: text(a, 'query'),
      kind: (['photo', 'video', 'audio'] as const).find((k) => text(a, 'kind').toLowerCase().startsWith(k)) ?? 'photo',
    }),
    label: (i) => `Find ${i.kind === 'audio' ? 'audio' : `${i.kind}s`}${i.query ? ` · ${short(i.query)}` : ''}`,
  },
};

export const TOOL_SPECS: ToolSpec[] = (Object.keys(TOOLS) as ToolName[]).map((name) => ({
  name,
  description: TOOLS[name].description,
  params: TOOLS[name].params,
}));

export const isTool = (name: string): name is ToolName => Object.hasOwn(TOOLS, name);

/** A checked call, ready to show and run. */
export type Prepared = {
  name: ToolName;
  label: string;
  confirm: boolean;
  run(device: Device): Promise<Outcome>;
};

export function prepareCall(name: ToolName, args: ToolArgs, now: Date, heard: string): Prepared {
  const go = <K extends ToolName>(k: K): Prepared => {
    const tool = TOOLS[k];
    const input = tool.prepare(args, now, heard);
    return {
      name: k,
      label: tool.label(input, now),
      confirm: !!tool.confirm,
      run: (device) => device[k](input),
    };
  };
  return go(name);
}

// ---------------------------------------------------------------------------
// Wording shared by the device and its test double

export type CalendarEntry = { title: string; at: Date; allDay?: boolean; place?: string };

export function describeEvents(events: CalendarEntry[], from: Date, to: Date, now: Date): string {
  const span = +from === +to ? sayDay(from, now) : `${sayDay(from, now)} to ${sayDay(to, now)}`;
  if (!events.length) return `Nothing on the calendar for ${span}.`;
  const lines = events
    .slice(0, 20)
    .map((e) => `- ${sayDay(e.at, now)}, ${e.allDay ? 'all day' : sayTime(e.at)}: ${short(e.title, 80)}${e.place ? ` at ${short(e.place, 60)}` : ''}`);
  return `On the calendar for ${span}:\n${lines.join('\n')}`;
}

/** Answered by the action itself; the model is not asked again. */
export const act = (say: string): Outcome => ({ result: say, say });
/** Opened for the user to finish. The model has to know, or it claims "I've sent it". */
export const handOver = (say: string): Outcome => ({
  result: `${say} (Not sent or called yet. Only the user can do that.)`,
  say,
});

/**
 * "Actually, make it 7:30" sets a second alarm: Android lets no app take back
 * the first one. The user has to know that it will still ring.
 */
const CORRECTION = /\b(?:actually|instead|change|move|make it|make that|not|rather|sorry)\b/i;
const EARLIER: { [K in ToolName]?: { made: RegExp; note: string } } = {
  set_alarm: { made: /^Alarm set for/m, note: 'The earlier alarm is still on. You can turn it off in your clock app.' },
  set_reminder: { made: /^I'll remind you/m, note: "You'll still get the earlier reminder too." },
  create_event: { made: /^Added “/m, note: 'The earlier entry is still there. You can delete it in your calendar app.' },
};
const REPEATS = /\b(?:(?:every|each) (?:\w*day|morning|afternoon|evening|night|week|weekend|month|hour)|daily|weekly|weekdays)\b/i;

/** What the user may take for granted about an action, but is not so. */
export function caveat(name: ToolName, message: string, lastReply: string): string {
  const e = EARLIER[name];
  if (!e) return '';
  return (
    (CORRECTION.test(message) && e.made.test(lastReply) ? ` ${e.note}` : '') +
    (REPEATS.test(message) ? " This is for one time only: I can't make it repeat yet." : '')
  );
}

export const said = {
  alarm: (at: Date, now: Date) => `Alarm set for ${sayWhen(at, now)}.`,
  reminder: (what: string, at: Date, now: Date) => `I'll remind you ${sayWhen(at, now)}: ${what}.`,
  event: (i: Inputs['create_event'], now: Date) =>
    `Added “${i.title}” to your calendar for ${i.allDay ? sayDay(i.at, now) : sayWhen(i.at, now)}.`,
  battery: (percent: number, charging: boolean) =>
    `Your battery is at ${percent}%${charging ? ' and charging' : ', not charging'}.`,
  // An app may only change the brightness of its own window.
  brightness: (percent: number) => `Brightness is ${percent}% while Whisper is open.`,
  torch: (on: boolean) => (on ? 'The torch is on.' : 'The torch is off.'),
  copied: () => 'Copied to your clipboard.',
  maps: (place: string) => `Opening maps for ${place}.`,
  opened: (u: string) => `Opening ${u.replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, '')}.`,
  call: (who: string) => `The dialer is ready to call ${who}.`,
  sms: (who: string) => `Your message to ${who} is ready. Press send when you're happy with it.`,
  email: (who: string) => `Your email to ${who} is ready. Press send when you're happy with it.`,
  noAddress: (who: string, what: string) => `${who} has no ${what} in your contacts.`,
  noContact: (who: string) => `I couldn't find “${who}” in your contacts.`,
  which: (who: string, names: string[]) =>
    `You have more than one “${who}”: ${names.slice(0, 5).join(', ')}. Which one?`,
};

const MEDIA_WORDS = new Set(
  'a all any audio file files find image images latest me my newest of on photo photos picture pictures recent show the video videos'.split(' '),
);

/** Whether a file is what was asked for. No particular words: the newest are. */
export function mediaMatches(filename: string, query: string): boolean {
  const name = filename.toLowerCase();
  return query
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w && !MEDIA_WORDS.has(w))
    .every((w) => name.includes(w.length > 4 ? w.replace(/s$/, '') : w));
}
