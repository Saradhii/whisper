import { describe, expect, it } from 'vitest';

import { askAloud, isYes } from './yes';

describe('isYes', () => {
  it.each(['Yes.', 'Yeah, go ahead', 'yep', 'OK', 'Sure, do it.', 'Um, yes please', "That's right", 'No problem'])(
    'takes "%s" for a yes',
    (s) => expect(isYes(s)).toBe(true),
  );
  it.each(['No.', "No, don't", 'Yes, no, wait', 'cancel that', 'Actually make it 8', 'Okay, not that one', '', 'What time is it?', 'yesterday'])(
    'does nothing on "%s"',
    (s) => expect(isYes(s)).toBe(false),
  );
});

it('asks in words', () => {
  expect(askAloud('Set alarm · tomorrow at 7:00 am')).toBe('Set alarm, tomorrow at 7:00 am. Shall I?');
});
