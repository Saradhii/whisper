import { describe, expect, it } from 'vitest';

import { ALL_SCENARIOS } from './eval/scenarios';
import { isSingleIntent, requestsAction } from './singleIntent';

describe('isSingleIntent', () => {
  it('accepts one plain ask', () => {
    for (const r of [
      'set an alarm for 7am',
      'Set an alarm for 7 tomorrow morning',
      'Remind me to call the plumber at 6pm today',
      "What's on my calendar this week?",
      'Dim the screen to 30 percent',
      'Turn on the torch light',
      'Add dinner at Toit on Saturday at 8:30pm',
      'How much battery do I have left?',
      "Text Arun that I'm running ten minutes late",
    ]) {
      expect(isSingleIntent(r), r).toBe(true);
    }
  });

  it('rejects anything that could join a second ask', () => {
    for (const r of [
      'set an alarm for 7 and remind me at 8',
      "find Arun's number then text him",
      'check battery, dim the screen if low',
      'dim the screen if the battery is low',
      'set an alarm for 7. Text Arun I am late',
      'set an alarm for 7\nremind me at 8',
      'call Arun or Priya',
      'set an alarm for 7; remind me at 8',
      'alarm at 7 & reminder at 8',
      'alarm at 7 + reminder at 8',
      'remind me to stretch also set an alarm',
      'open the map but not the browser',
      'remind me when I get home',
      'turn on the torch while I look for my keys',
      'remind me before the meeting starts',
      'text Arun after the call',
      'set an alarm unless I already have one',
      'set an alarm plus a reminder',
      'call Arun too',
    ]) {
      expect(isSingleIntent(r), r).toBe(false);
    }
  });

  it('rejects empty and over-long requests', () => {
    expect(isSingleIntent('')).toBe(false);
    expect(isSingleIntent('   ')).toBe(false);
    expect(isSingleIntent(`remind me to ${'really '.repeat(30)}stretch`)).toBe(false);
  });

  it('matches joiners as whole words only', () => {
    // "oranges" and "band" contain joiners as substrings; each is one ask.
    expect(isSingleIntent('remind me to buy oranges at 6pm')).toBe(true);
    expect(isSingleIntent('Put band practice on my calendar for Friday at 1pm')).toBe(true);
  });

  it('never calls a corpus request that needs two different tools a single ask', () => {
    // The skip is reachable only when this is true, so a request expecting a
    // second, different call after a terminal one would lose it. Chains that
    // START with a non-terminal lookup (a contact, a web search) keep planning
    // after the lookup whatever this says, so they are not what this checks.
    for (const s of ALL_SCENARIOS) {
      for (const t of s.turns) {
        const names = new Set(t.expect.calls.map((c) => c.name));
        const first = t.expect.calls[0]?.name ?? '';
        const lookupFirst = first === 'search_contacts' || first === 'web_search';
        if (names.size > 1 && !lookupFirst) {
          expect(isSingleIntent(t.user), `${s.id}: ${t.user}`).toBe(false);
        }
      }
    }
  });
});

describe('requestsAction', () => {
  it('flags requests that ask the phone to do something', () => {
    expect(requestsAction('email Priya my schedule for tomorrow')).toBe(true);
    expect(requestsAction('text Arun my battery level')).toBe(true);
    expect(requestsAction('set the brightness to half')).toBe(true);
  });

  it('leaves plain questions alone', () => {
    for (const r of [
      "What's on my calendar this week?",
      'Am I free tomorrow?',
      'How much battery do I have left?',
      'Is my phone charging?',
      'Find my beach photos',
      'Show me my most recent photos',
      'Find the voice memo I recorded yesterday',
    ]) {
      expect(requestsAction(r), r).toBe(false);
    }
  });
});
