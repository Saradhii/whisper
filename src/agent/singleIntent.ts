// Is this request ONE ask? Decides whether the loop may skip the planning
// generation that follows a successful terminal tool call (see loop.ts).
//
// WHY THIS EXISTS — measured with the real model on host: a single-tool turn
// runs plan → tool → plan → answer, and the second plan's only output on a
// single-intent request is {"respond": true}. It costs ~110-190 prompt tokens
// and a decode, 1.4-2.3s on host and ~1s on a phone, on every tool turn.
//
// WHY IT FAILS TOWARD PLANNING.
// The skip happens AFTER a tool ran, so it cannot reproduce the worst bug this
// app has shipped in its original form (narrating an action instead of taking
// it — the first action is already done). What it can do is the same bug one
// step later: "set an alarm for 7 and remind me at 8" sets the alarm, skips the
// plan that would have scheduled the reminder, and the answer generation —
// unconstrained — is free to say "done, both set". So a false `true` here is a
// silent lie about the second half of a request; a false `false` costs one
// planning generation the turn was paying anyway. Every rule below is built to
// be wrong in the second direction only, and anything unrecognised is NOT
// single-intent.
//
// It is a SHAPE test, not a parser. It never tries to understand the request;
// it rejects every surface feature through which a second ask can be joined on
// — conjunctions and sequencing words, list punctuation, a second sentence, a
// line break, length — and says yes only to what is left.

/**
 * Words that join, sequence or condition clauses. Any one of them means the
 * request may carry a second ask, or an ask that depends on a result ("dim the
 * screen if the battery is low" — the condition is the planner's job, and it
 * can only see it by planning again).
 *
 * The list is generous on purpose: "remind me to call mom before 5" is one ask
 * and plans anyway because of `before`. That costs a generation, not a lie.
 */
const JOINERS = new Set([
  'and', 'then', 'also', 'plus', 'after', 'afterwards', 'before', 'if', 'unless',
  'when', 'whenever', 'while', 'or', 'but', 'too', 'both', 'either', 'next',
  'first', 'once',
]);

/** Punctuation that lists or joins: `,` `;` `&` `+`, and a line break. */
const JOINING_PUNCTUATION = /[,;&+\n\r]/;

/**
 * A sentence terminator with more words after it: "Set an alarm for 7. Text
 * Arun." is two asks. A trailing "?" or "!" is fine. Abbreviations ("Dr.
 * Rao") trip this too, and planning is the safe answer for them.
 */
const SECOND_SENTENCE = /[.!?]\s+\S/;

/** A single ask is short. Long requests carry clauses this test cannot see. */
const MAX_WORDS = 25;

function words(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/['’]/g, '') // "what's" -> "whats", so the apostrophe never splits a word
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

/**
 * True when `request` is certainly a single ask. False is always safe.
 */
export function isSingleIntent(request: string): boolean {
  const trimmed = request.trim();
  if (!trimmed) return false;
  if (JOINING_PUNCTUATION.test(trimmed)) return false;
  if (SECOND_SENTENCE.test(trimmed)) return false;
  const ws = words(trimmed);
  if (!ws.length || ws.length > MAX_WORDS) return false;
  return !ws.some((w) => JOINERS.has(w));
}

/**
 * Verbs that ask the phone to DO something. Used only after a READ (a terminal
 * tool that does not mutate): "what's on my calendar tomorrow" is answered by
 * the read itself, but "email Priya my schedule for tomorrow" is one intent
 * whose read is only the first step — the composer comes after it, and the
 * conjunction test above cannot see that because there is no conjunction.
 *
 * Over-matching is the safe direction again: "do I have a call tomorrow" plans
 * once more after the calendar read, which is what it did before this existed.
 */
const ACTION_VERBS = new Set([
  'text', 'message', 'sms', 'whatsapp', 'email', 'mail', 'send', 'tell', 'share',
  'forward', 'reply', 'call', 'dial', 'ring', 'open', 'launch', 'copy', 'paste',
  'save', 'remind', 'reminder', 'alarm', 'schedule', 'book', 'add', 'create',
  'put', 'set', 'turn', 'switch', 'dim', 'brighten', 'navigate', 'directions',
  'play', 'delete', 'cancel', 'move', 'change', 'post',
]);

/**
 * True when `request` names an action. A read may only end the turn when this
 * is false. Unlike `isSingleIntent`, TRUE is the safe answer here.
 */
export function requestsAction(request: string): boolean {
  return words(request).some((w) => ACTION_VERBS.has(w));
}
