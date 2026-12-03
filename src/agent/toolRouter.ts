// Which tools a request could plausibly want — decided in code, before the
// planner ever sees it.
//
// WHY THIS EXISTS. On a real phone (2026-12-03, Llama 3.2 3B Instruct) plain
// conversation drew tools it had nothing to do with: "Going good who are you?"
// ran search_contacts for "Whisper"; "which model are you?" ran get_battery,
// then compose_email to support@example.com, then read_clipboard. The same
// conversation replayed through the host harness reproduces it with the real
// GGUF, grammar and prompt (search_contacts "assistant", search_phone_media
// "assistant models"). The planner is offered all ~20 tools on every turn and
// a 3B model, asked to choose between a tool and {"respond": true}, picks a
// tool far too often — the prompt has said "MOST turns need no tool" for
// months and it does not hold on this model.
//
// So the choice is narrowed before it is made. Each tool lists the words a
// request for it actually uses; the grammar only offers the tools whose words
// appear, and a request that names no tool domain at all skips planning and is
// answered directly — no planning generation, so chat is faster too.
//
// THE ASYMMETRY, STATED HONESTLY. This fails toward ANSWERING: a tool request
// phrased with none of these words is answered in words, and the answer note
// on that path forbids claiming any action was taken. The vocabularies are
// therefore generous, and every tool request in the eval corpus must route to
// its tools (toolRouter.test.ts asserts it). A miss is visible — the user sees
// no chip and can rephrase — where a wrong tool is an email draft nobody asked
// for.
//
// The system prompt's tool catalog is NOT narrowed: it is the cached prefix,
// and changing it per turn would throw away the KV cache. Only the grammar —
// which costs nothing to vary — is.

type Route = {
  tools: string[];
  /** Matched against the normalised request (lowercase, apostrophes removed). */
  when: RegExp;
};

const DAY =
  '(?:today|tonight|tomorrow|yesterday|monday|tuesday|wednesday|thursday|friday|saturday|sunday|weekend|this week|next week)';
/** A clock time: 6pm, 6:15, 6 30 am, at 7, noon, midnight. */
const CLOCK = '(?:\\b\\d{1,2}(?::\\d{2})?\\s*(?:am|pm)\\b|\\b\\d{1,2}:\\d{2}\\b|\\bat \\d{1,2}\\b|\\bnoon\\b|\\bmidnight\\b)';
/** An offset from now: in 30 minutes, in an hour, in a couple of hours. */
const OFFSET = '(?:\\bin (?:an?|\\d+|one|two|three|four|five|ten|fifteen|twenty|thirty|forty|half an?|a few|a couple of|a bit|a while)\\b)';
const PHONE_NO = '(?:\\+?\\d[\\d -]{6,}\\d)';
const EMAIL_ADDR = '(?:\\b[\\w.+-]+@[\\w-]+\\.[\\w.]+\\b)';
const URL = '(?:https?://|\\bwww\\.|\\b[a-z0-9-]+\\.(?:com|org|net|in|io|dev|co|app|ai|gov|edu|info|me)\\b)';

const re = (s: string) => new RegExp(s);

const ROUTES: Route[] = [
  {
    tools: ['list_calendar_events', 'create_calendar_event'],
    when: re(
      `\\b(?:calendar|agenda|schedule|scheduled|events?|meetings?|appointments?|booked|busy)\\b` +
        `|\\b(?:am i|are we) (?:free|doing|busy)\\b` +
        // "What have I got on Monday?", "Anything on tomorrow?"
        `|\\b(?:what|whats|anything|have i|do i|got)\\b.*\\b${DAY}\\b` +
        `|\\b(?:add|put|book|block|create|plan)\\b.*(?:\\b${DAY}\\b|${CLOCK})`,
    ),
  },
  {
    tools: ['schedule_reminder'],
    when: re(`\\b(?:remind|reminder|reminders|forget|nudge)\\b|${OFFSET}.*\\b(?:min|mins|minutes?|hours?|hrs?)\\b`),
  },
  {
    tools: ['set_alarm'],
    when: re(`\\b(?:alarms?|wake|waking|wakeup|snooze)\\b|\\b(?:be|get) up\\b`),
  },
  {
    tools: ['search_contacts'],
    when: re(`\\b(?:contacts?|numbers?|email address|address of)\\b`),
  },
  {
    tools: ['dial_number', 'search_contacts'],
    when: re(`\\b(?:call|ring|dial)\\b|^phone\\b|${PHONE_NO}`),
  },
  {
    tools: ['compose_sms', 'search_contacts'],
    when: re(`\\b(?:text|sms|message|msg|whatsapp)\\b|${PHONE_NO}`),
  },
  {
    tools: ['compose_email', 'search_contacts'],
    when: re(`\\b(?:e-?mail|mail)\\b|${EMAIL_ADDR}`),
  },
  {
    tools: ['open_maps'],
    when: re(
      `\\b(?:maps?|directions?|navigate|navigation|route|nearest|nearby|near me|take me to|way to|get to|how far)\\b`,
    ),
  },
  {
    tools: ['open_url', 'web_fetch', 'web_search'],
    when: re(`${URL}|\\b(?:website|webpage|web page|site|link|url|browser)\\b`),
  },
  {
    tools: ['web_search', 'web_fetch'],
    when: re(
      `\\b(?:search|google|look up|lookup|look for|find out|web|internet|online|news|headlines|weather|forecast|` +
        `temperature|latest|current|currently|price|prices|cost of|score|scores|match|results?|won|winner|` +
        `open|opening|closing|close|hours|timings?|how late|when does|release date|stock|exchange rate|` +
        `page|article)\\b`,
    ),
  },
  { tools: ['get_battery'], when: re(`\\b(?:battery|charge|charging|charged|charger)\\b`) },
  {
    tools: ['read_clipboard', 'write_clipboard'],
    when: re(`\\b(?:clipboard|copy|copied|paste|pasted)\\b`),
  },
  {
    tools: ['set_brightness'],
    when: re(`\\b(?:brightness|bright|brighter|dim|dimmer|darker|screen|display)\\b`),
  },
  {
    tools: ['toggle_torch'],
    when: re(`\\b(?:torch|flashlight|flash light|flash)\\b|\\blight\\b.*\\b(?:on|off)\\b|\\b(?:on|off)\\b.*\\blight\\b`),
  },
  {
    tools: ['get_location', 'open_maps'],
    when: re(`\\b(?:where am i|where i am|my location|current location|my address|coordinates|gps|near me)\\b`),
  },
  {
    tools: ['search_phone_media'],
    when: re(
      `\\b(?:photos?|pictures?|pics?|images?|videos?|clips?|screenshots?|gallery|selfies?|memos?|recordings?|` +
        `recorded|audio|music|songs?|albums?)\\b`,
    ),
  },
];

/** Every tool name some route can offer. */
export const ROUTED = new Set(ROUTES.flatMap((r) => r.tools));

/**
 * Short replies that only make sense against the previous request — "yes do
 * it", "make it 8 instead", "send it". These inherit the previous request's
 * tools; anything longer is a new request and stands on its own words.
 */
const FOLLOW_UP =
  /\b(?:it|them|again|instead|same|too|also|go ahead)\b/;
const FOLLOW_UP_MAX_WORDS = 6;

export function normalise(text: string): string {
  return text.toLowerCase().replace(/['’]/g, '').replace(/\s+/g, ' ').trim();
}

function match(request: string): Set<string> {
  const text = normalise(request);
  const out = new Set<string>();
  if (!text) return out;
  for (const r of ROUTES) if (r.when.test(text)) for (const t of r.tools) out.add(t);
  return out;
}

/**
 * The tools the planner may choose from for `request`, in `available` order.
 * Empty means: no tool domain was named — answer without planning.
 *
 * `previousRequest` is the user's message before this one; a short follow-up
 * that names no domain of its own inherits its tools.
 */
export function routeTools(request: string, available: string[], previousRequest = ''): string[] {
  // A tool with no vocabulary here is always offered: a tool added to the app
  // must never become silently unreachable because nobody taught this file its
  // words. toolRouter.test.ts insists every shipped tool has a route.
  const unrouted = available.filter((n) => !ROUTED.has(n));
  let hits = match(request);
  if (hits.size === 0 && previousRequest) {
    const text = normalise(request);
    if (text.split(' ').length <= FOLLOW_UP_MAX_WORDS && FOLLOW_UP.test(text)) hits = match(previousRequest);
  }
  return available.filter((n) => hits.has(n) || unrouted.includes(n));
}
