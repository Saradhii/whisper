import { describe, expect, it } from 'vitest';

import { Closing } from './closing';

/** What is left of a text that arrives a few letters at a time. */
function pass(text: string, owed = false): string {
  let out = '';
  const c = new Closing((s) => (out += s), owed);
  for (const piece of text.match(/[\s\S]{1,3}/g) ?? []) c.push(piece);
  c.finish();
  return out.trim();
}

describe('the closing words', () => {
  // All of these were written by the real model.
  it.each([
    'OK.',
    'OK. I have set an alarm for 6 am tomorrow and turned on the torch for you.',
    "OK. I've set a reminder for you to buy milk and eggs at 6 PM today.",
    "All set! I've set your alarm for 6 am tomorrow and turned on the torch for you.",
    "I've checked your calendar for tomorrow and also texted Arun to ask about lunch.",
  ])('drops "%s"', (s) => expect(pass(s)).toBe(''));

  it.each([
    ['The text has been sent to Arun. Anything else?', 'Anything else?'],
    ['Your alarm is now set.', ''],
    [
      'I checked your calendar for tomorrow and saw a lunch with Priya at 1:00 PM. I have also sent a text to Arun asking what time lunch is.',
      'I checked your calendar for tomorrow and saw a lunch with Priya at 1:00 PM.',
    ],
  ])('keeps only what is new in "%s"', (s, left) => expect(pass(s)).toBe(left));

  it.each([
    "Why don't scientists trust atoms? Because they make up everything!",
    'Here is a joke for you: why did the bulb blush? It saw the light switch.',
    'The capital of France is Paris.',
    'It is 3.5 km away, about 40 minutes on foot.',
    'You have a team standup at 9:30 AM tomorrow.',
    'Rain falls on the town,\nputting out the evening sun.',
  ])('leaves "%s" alone', (s) => expect(pass(s)).toBe(s));

  it('finds the news behind a report', () =>
    expect(pass('I have set an alarm for 5 AM tomorrow and your calendar shows a team standup at 9:30 AM.')).toBe(
      'Your calendar shows a team standup at 9:30 AM.',
    ));

  it('keeps a report that may hold an answer the user waits for', () => {
    const s = 'I set the alarm, while tomorrow has a standup at 9:30 AM.';
    expect(pass(s, true)).toBe(s);
    expect(pass(s)).toBe('');
    expect(pass("I've sent it to Arun.", true)).toBe('');
  });
});
