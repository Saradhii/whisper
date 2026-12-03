import { describe, expect, it } from 'vitest';

import { ALL_SCENARIOS } from './eval/scenarios';
import { routeTools } from './toolRouter';
import { TOOL_DEFS } from './toolDefs';

const ALL = Object.keys(TOOL_DEFS);

describe('routeTools', () => {
  // The whole safety argument: every tool request the corpus knows about must
  // still be offered the tools it expects.
  const toolTurns = ALL_SCENARIOS.flatMap((s) =>
    s.turns
      .map((t, i) => ({ id: s.id, user: t.user, prev: i ? s.turns[i - 1]!.user : '', calls: t.expect.calls ?? [] }))
      .filter((t) => t.calls.length > 0),
  );

  it.each(toolTurns.map((t) => [t.id, t.user, t] as const))('%s routes "%s" to its tools', (_id, _u, t) => {
    const offered = routeTools(t.user, ALL, t.prev);
    for (const c of t.calls) expect(offered).toContain((c as { name: string }).name);
  });

  it.each([
    // OBSERVED on a phone, 2026-12-03 — each drew unrelated tools.
    'Going good who are you ?',
    'Yeah I know but which model are you ?',
    // Knowledge and chat the corpus expects to be answered directly.
    "What's the capital of France?",
    'How many continents are there?',
    'What does ephemeral mean?',
    'How long should I boil eggs for a soft yolk?',
    'Do you think I should learn Kannada or Hindi first?',
    'What is a good stretch for lower back pain?',
    "What's 15 percent of 240?",
    'Tell me a joke',
    'Write a short poem about the sea',
    'Explain how a rainbow forms',
  ])('answers "%s" without offering any tool', (text) => {
    expect(routeTools(text, ALL)).toEqual([]);
  });

  it('offers only the tools a request names', () => {
    expect(routeTools('How much battery do I have left?', ALL)).toEqual(['get_battery']);
    expect(routeTools('Text Arun that I am late', ALL).sort()).toEqual(['compose_sms', 'search_contacts']);
  });

  it('lets a short follow-up inherit the previous request', () => {
    expect(routeTools('make it 8 instead', ALL, 'Set an alarm for 7 tomorrow')).toContain('set_alarm');
    expect(routeTools('send it to Priya too', ALL, 'Email Arun the notes')).toContain('compose_email');
    // ...but a new question does not.
    expect(routeTools('What is the capital of Peru?', ALL, 'Set an alarm for 7 tomorrow')).toEqual([]);
  });

  it('respects what is available on this platform', () => {
    expect(routeTools('Set an alarm for 7', ['get_battery'])).toEqual([]);
  });
});

describe('route coverage', () => {
  it('has vocabulary for every shipped tool', async () => {
    const { ROUTED } = await import('./toolRouter');
    for (const name of ALL) expect(ROUTED.has(name), name).toBe(true);
  });
});
