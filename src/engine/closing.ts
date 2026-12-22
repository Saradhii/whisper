// What the model adds after an action in a longer request.
//
// By then the user has seen the outcome, from the code that knows it. The model
// is asked to do only what is left, but likes to report the action once more,
// and gets it wrong: it says "I've sent it" about a message that was only
// drafted. So its closing words pass through here a sentence at a time, and
// the ones that only report an action are left out. A joke, a fact or something
// it read in the calendar goes through.

const SENT = 'sent|texted|messaged|emailed|called|dialed|dialled|reminded|asked|told|notified';
const DID = `${SENT}|set|turned|switched|added|created|scheduled|opened|copied|put|drafted|prepared|adjusted|changed|updated`;
const ALSO = '(?: also| just| now| already| successfully| then){0,2}';

/** Sentences that say one of the things in `did` was done. */
function reports(did: string): (s: string) => boolean {
  /** "I've also sent" */
  const mine = new RegExp(`\\bI(?:'ve| have|'ll| will)?${ALSO} (?:${did})\\b`, 'i');
  /** "I checked your calendar and also texted" */
  const second = new RegExp(`\\band(?: have)?${ALSO} (?:${did})\\b`, 'i');
  /** "has been sent" */
  const passive = new RegExp(`\\b(?:has|have) been${ALSO} (?:${did})\\b`, 'i');
  return (s) => mine.test(s) || (/\bI\b/.test(s) && second.test(s)) || passive.test(s);
}
const saysDone = reports(DID);
const saysSent = reports(SENT);
/** "your alarm is now set" */
const THING = /\b(?:alarm|reminder|message|text|email|event|appointment|torch|flashlight|dialer|brightness)\b/i;
const IS_DONE = new RegExp(`\\b(?:is|are|was)${ALSO} (?:set|sent|on|off|added|ready|scheduled|created)\\b`, 'i');
const FILLER = /^(?:ok|okay|done|all set|all done|you're all set|sure|sure thing|great|got it|no problem)$/i;
/** "I've set your alarm, and | your calendar shows a standup at 9:30." */
const NEWS = /\band ((?:here|there)(?:['’]s| is| are) |you(?:['’]ve| have) |your \w+ (?:shows|has|is|says|includes) )/i;

/**
 * What is new in a sentence. `owed` says the user is still waiting for something
 * that was looked up. The sentence may hold it, so then only a claim to have
 * sent something is reason enough to drop it.
 */
export function newIn(sentence: string, owed: boolean): string {
  const s = sentence.replace(/\s+/g, ' ').replace(/’/g, "'").replace(/[.!?…"”)]/g, '').trim();
  if (!/[\p{L}\p{N}]/u.test(s) || FILLER.test(s)) return '';
  const done = saysDone(s);
  if (!done && !(THING.test(s) && IS_DONE.test(s))) return sentence;
  const news = done ? NEWS.exec(sentence) : null;
  if (news) {
    const rest = sentence.slice(news.index + 4);
    return rest[0]!.toUpperCase() + rest.slice(1);
  }
  return owed && !saysSent(s) ? sentence : '';
}

export class Closing {
  private buf = '';

  constructor(
    private readonly onText: (s: string) => void,
    private readonly owed = false,
  ) {}

  push(chunk: string): void {
    this.buf += chunk;
    for (;;) {
      // A sentence is over once something follows it: "3.5" is not two.
      const end = /[.!?…]["”')]?\s|\n/.exec(this.buf);
      if (!end) return;
      this.pass(this.buf.slice(0, end.index + end[0].length));
      this.buf = this.buf.slice(end.index + end[0].length);
    }
  }

  finish(): void {
    this.pass(this.buf);
    this.buf = '';
  }

  private pass(sentence: string): void {
    const s = newIn(sentence, this.owed);
    if (s) this.onText(s);
  }
}
