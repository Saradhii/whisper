import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import type { AgentMessage, Engine, GenerateResult } from '@/src/engines/types';
import { approxTokens, clampResult, openingPrompt, runAgent, type AgentEvent } from './loop';
import { renderSearchTurn } from './parse';
import { agentPrefix, CHAT_SUFFIX } from './prompt';
import * as Trace from './trace';
import { defineTool } from './types';

type Seen = {
  messages: AgentMessage[];
  grammar: boolean;
  /** The grammar text, so tests can assert on the respond escape hatch. */
  grammarText?: string;
  temperature?: number;
};

// Fake engine: replays a scripted list of decision/answer texts and records
// every message list + options it receives. Planning turns are grammar-
// constrained (opts.grammar set); the final turn streams (onToken).
function fakeEngine(script: string[]) {
  const seen: Seen[] = [];
  let turn = 0;
  const engine: Engine = {
    load: async () => {},
    stop: async () => {},
    unload: async () => {},
    generate: async (messages, onToken, opts) => {
      seen.push({
        messages: JSON.parse(JSON.stringify(messages)),
        grammar: !!opts?.grammar,
        ...(opts?.grammar ? { grammarText: opts.grammar } : {}),
        ...(opts?.temperature !== undefined ? { temperature: opts.temperature } : {}),
      });
      const text = script[Math.min(turn++, script.length - 1)]!;
      if (!opts?.grammar && text) onToken(text); // final turn streams
      const res: GenerateResult = { text, toolCalls: [] };
      return res;
    },
  };
  return { engine, seen };
}

const echoTool = defineTool({
  name: 'echo',
  description: 'echo',
  params: z.object({ text: z.string() }),
  label: (a) => `Echo ${a.text}`,
  execute: async (a) => `echoed: ${a.text}`,
});

const guardedTool = defineTool({
  name: 'guarded',
  description: 'needs confirmation',
  params: z.object({}),
  label: () => 'Guarded action',
  requiresConfirmation: true,
  execute: async () => 'did the thing',
});

const cb = (events: AgentEvent[], allow = true) => ({
  onEvent: (e: AgentEvent) => events.push(e),
  confirm: async () => allow,
});

/** Turns that carry a grammar are planning/check turns; the last is the answer. */
const planning = (seen: Seen[]) => seen.filter((s) => s.grammar);
const finalTurn = (seen: Seen[]) => seen.filter((s) => !s.grammar);
/** The recovery grammar: tool calls only, no `respond` alternative. (The yes/no
 *  check grammar also lacks "respond", hence the toolcall requirement.) */
const forcedPlan = (seen: Seen[]) =>
  seen.filter((s) => s.grammarText?.includes('toolcall') && !s.grammarText.includes('respond'));

describe('runAgent (grammar-constrained)', () => {
  it('answers directly when the model responds without a tool', async () => {
    // respond → final answer. No probe in between: the forced-tool recovery
    // phase was removed after it started overriding correct decisions.
    const { engine, seen } = fakeEngine(['{"respond": true}', 'hi there']);
    const events: AgentEvent[] = [];
    // Not a pleasantry: a bare "hi" now takes the conversational fast path and
    // never reaches the planner, which would make this assert nothing.
    await runAgent(
      engine,
      [echoTool],
      [{ role: 'user', content: 'what is the capital of France' }],
      cb(events),
    );
    expect(seen[0]!.grammar).toBe(true); // decision
    expect(finalTurn(seen)).toHaveLength(1); // exactly one unconstrained turn
    expect(events).toContainEqual({ type: 'token', token: 'hi there' });
  });

  it('decodes planning decisions greedily, not at the chat temperature', async () => {
    // Sampling the decision at 0.7 is what let "set an alarm" become a promise
    // to set one — every planning turn must be temperature 0.
    const { engine, seen } = fakeEngine(['{"respond": true}', 'hi']);
    await runAgent(engine, [echoTool], [{ role: 'user', content: 'hi' }], cb([]));
    for (const turn of planning(seen)) expect(turn.temperature).toBe(0);
  });

  it('lays the turn out in three bands: stable prefix, turn reference, tail', async () => {
    // The band each thing lives in is a latency decision, and one accuracy
    // decision. The system prefix never changes at all — not even daily — so it
    // is prewarmed once and its KV snapshot survives midnight; the reference
    // block is rewritten once a turn and carries everything time-derived; the
    // trailing instruction on every planning step, which is why it is one
    // sentence long. eval/appendOnly.test.ts holds the property end-to-end.
    const { engine, seen } = fakeEngine(['{"respond": true}', 'hi']);
    const at = new Date('2026-08-02T09:30:00Z');
    // See above: the message must be one that still plans.
    await runAgent(engine, [echoTool], [{ role: 'user', content: 'what is the score' }], cb([]), at);
    const prompt = seen[0]!.messages;

    const system = prompt[0]!;
    expect(system.role).toBe('system');
    // Nothing time-derived here at all. A clock would invalidate the prefix
    // every turn; the DATE TABLE invalidated it every midnight, which cost a
    // full re-prefill of the prefix AND the history behind it. It also cost
    // accuracy: with the table this far from the decision point, a real model
    // stopped resolving "What have I got on Monday?" to a single day.
    expect(system.content).not.toContain('2026-08-02');
    expect(system.content).not.toContain('This week means today to');
    expect(system.content).not.toMatch(/Reference, not a request/);

    // The reference block sits AFTER the history — the history is the largest
    // stable region in the prompt and must not be moved by a ticking clock —
    // and carries the clock plus the user's own words.
    const reference = prompt[prompt.length - 2]!;
    expect(reference.content).toMatch(/Reference, not a request/);
    expect(reference.content).toContain('Sunday');
    expect(reference.content).toContain('"what is the score"');
    // The date table lives here, next to the decision, and nowhere else.
    expect(reference.content).toContain('2026-08-02');
    expect(reference.content).toContain('today Sunday 2026-08-02, tomorrow Monday');

    // The tail is the only thing rewritten between planning steps.
    const tail = prompt[prompt.length - 1]!;
    expect(tail.content).toBe(
      'Reply with exactly one JSON object: a tool call, or {"respond": true}.',
    );
  });

  it('opens with exactly the prefix the prewarm warms', async () => {
    // app/index.tsx warms `agentPrefix(TOOLS)` and nothing else. A turn that
    // renders that message even one byte differently warms a prefix llama.cpp
    // will not match, and the failure is SILENT — ~1804 tokens and ~28 seconds
    // of warming buy nothing, and the only symptom is that the app is as slow
    // as it always was. The date table moving in here is exactly the kind of
    // change that could have broken it.
    const at = new Date('2026-08-02T09:30:00Z');
    const { engine, seen } = fakeEngine(['{"respond": true}', 'hi']);
    await runAgent(engine, [echoTool], [{ role: 'user', content: 'what is the score' }], cb([]), at);
    expect(seen[0]!.messages[0]).toEqual(agentPrefix([echoTool])[0]);
  });

  it('leaves the reference block out of a turn that never plans', async () => {
    // The fast path's whole point is that a greeting costs ONE generation; a
    // clock the answer has to evaluate would give a chunk of that back.
    const { engine, seen } = fakeEngine(['Hello!']);
    await runAgent(engine, [echoTool], [{ role: 'user', content: 'hi' }], cb([]));
    expect(seen).toHaveLength(1);
    for (const m of seen[0]!.messages) expect(m.content).not.toMatch(/Reference, not a request/);
  });

  it('emits a plan event for every decision', async () => {
    const { engine } = fakeEngine([
      '{"tool": "echo", "arguments": {"text": "yo"}}',
      '{"respond": true}',
      'done',
    ]);
    const events: AgentEvent[] = [];
    await runAgent(engine, [echoTool], [{ role: 'user', content: 'echo yo' }], cb(events));
    const plans = events.filter((e) => e.type === 'plan');
    expect(plans).toHaveLength(2);
    expect(plans[0]).toMatchObject({ step: 0, text: '{"tool": "echo", "arguments": {"text": "yo"}}' });
  });

  it('executes a tool then streams a final answer', async () => {
    const { engine, seen } = fakeEngine([
      '{"tool": "echo", "arguments": {"text": "yo"}}',
      '{"respond": true}',
      'I echoed yo.',
    ]);
    const events: AgentEvent[] = [];
    await runAgent(engine, [echoTool], [{ role: 'user', content: 'echo yo' }], cb(events));
    expect(events).toContainEqual({ type: 'tool', name: 'echo', label: 'Echo yo', status: 'running' });
    expect(events).toContainEqual({ type: 'tool', name: 'echo', label: 'Echo yo', status: 'done' });
    // The tool result is fed back into the conversation for the model.
    const withResult = seen.find((s) =>
      s.messages.some((m) => m.role === 'user' && m.content.startsWith('Result of echo:')),
    );
    expect(withResult).toBeDefined();
    expect(events).toContainEqual({ type: 'token', token: 'I echoed yo.' });
  });

  it('feeds invalid model arguments back as a validation message', async () => {
    const { engine, seen } = fakeEngine([
      '{"tool": "echo", "arguments": {"wrong": 1}}',
      '{"respond": true}',
      'ok',
    ]);
    const events: AgentEvent[] = [];
    await runAgent(engine, [echoTool], [{ role: 'user', content: 'x' }], cb(events));
    const toolResult = seen
      .flatMap((s) => s.messages)
      .find((m) => m.role === 'user' && m.content.includes('Result of echo:'));
    expect(toolResult?.content).toMatch(/Invalid arguments/);
    // And the chip says so. Bad arguments used to come back as an ordinary
    // result: a green tick over a call that never ran.
    expect(events).toContainEqual({ type: 'tool', name: 'echo', label: 'echo', status: 'error' });
  });

  it('does not spend the retry on arguments that cannot become valid', async () => {
    // A tool that threw may work next time; the same rejected arguments never
    // will. Only the first costs an execution.
    const { engine } = fakeEngine(['{"tool": "echo", "arguments": {"wrong": 1}}']);
    const events: AgentEvent[] = [];
    await runAgent(engine, [echoTool], [{ role: 'user', content: 'x' }], cb(events));
    expect(events.filter((e) => e.type === 'tool' && e.status === 'running')).toHaveLength(1);
  });

  it('denied confirmation skips execution and tells the model', async () => {
    const { engine, seen } = fakeEngine([
      '{"tool": "guarded", "arguments": {}}',
      '{"respond": true}',
      'understood',
    ]);
    const events: AgentEvent[] = [];
    await runAgent(engine, [guardedTool], [{ role: 'user', content: 'x' }], cb(events, false));
    expect(events).toContainEqual({ type: 'tool', name: 'guarded', label: 'Guarded action', status: 'denied' });
    expect(
      seen.flatMap((s) => s.messages).find((m) => m.content.includes('Result of guarded:'))
        ?.content,
    ).toMatch(/REFUSED/);
  });

  it('never force-retries an action the user denied', async () => {
    // Denial leaves zero successful runs — the recovery pass must still not
    // fire, or "Deny" would be silently overridden.
    const { engine, seen } = fakeEngine([
      '{"tool": "guarded", "arguments": {}}',
      '{"respond": true}',
      'understood',
    ]);
    const events: AgentEvent[] = [];
    await runAgent(engine, [guardedTool], [{ role: 'user', content: 'x' }], cb(events, false));
    expect(forcedPlan(seen)).toHaveLength(0);
    expect(events.filter((e) => e.type === 'tool' && e.status === 'done')).toHaveLength(0);
  });

  it('reports unknown tools instead of crashing', async () => {
    const { engine, seen } = fakeEngine([
      '{"tool": "nope", "arguments": {}}',
      '{"respond": true}',
      'sorry',
    ]);
    await runAgent(engine, [echoTool], [{ role: 'user', content: 'x' }], cb([]));
    expect(
      seen.flatMap((s) => s.messages).find((m) => m.content.includes('does not exist')),
    ).toBeDefined();
  });

  it('surfaces a tool execution error as a result, not an exception', async () => {
    const boom = defineTool({
      name: 'boom',
      description: 'throws',
      params: z.object({}),
      label: () => 'Boom',
      execute: async () => {
        throw new Error('kapow');
      },
    });
    const { engine, seen } = fakeEngine([
      '{"tool": "boom", "arguments": {}}',
      '{"respond": true}',
      'oh no',
    ]);
    const events: AgentEvent[] = [];
    await runAgent(engine, [boom], [{ role: 'user', content: 'x' }], cb(events));
    expect(events).toContainEqual({ type: 'tool', name: 'boom', label: 'Boom', status: 'error' });
    expect(
      seen.flatMap((s) => s.messages).find((m) => m.content.includes('Result of boom:'))?.content,
    ).toBe('Result of boom: Tool error: kapow');
  });

  it('stops after MAX_STEPS when the model keeps finding new calls to make', async () => {
    // A fresh tool each time, so neither repeat suppression nor the per-tool
    // cap can be what ends the loop — only the step cap can, and the user must
    // still get a reply when it does.
    const many = [0, 1, 2, 3, 4].map((i) =>
      defineTool({
        name: `step${i}`,
        description: 'step',
        params: z.object({}),
        label: () => `Step ${i}`,
        execute: async () => 'stepped',
      }),
    );
    let n = 0;
    const engine: Engine = {
      load: async () => {},
      stop: async () => {},
      unload: async () => {},
      generate: async (_m, _onToken, opts) =>
        opts?.grammar
          ? { text: `{"tool": "step${n++}", "arguments": {}}`, toolCalls: [] }
          : { text: 'done', toolCalls: [] },
    };
    const events: AgentEvent[] = [];
    await runAgent(engine, many, [{ role: 'user', content: 'x' }], cb(events));
    // The cap, not the model, ends planning — and the user still gets a reply.
    expect(events.filter((e) => e.type === 'plan')).toHaveLength(4);
    expect(events).toContainEqual({ type: 'token', token: 'done' });
  });
});

// The failure in the shipped build: one "set an alarm" produced two alarms, and
// one "what's on my calendar" produced five identical reads. The planner reads
// its own tool result, sees a context that still looks exactly like the original
// request, and — at temperature 0 — deterministically decides the same call
// again. Nothing downstream can undo a second alarm, so the loop refuses to
// place the call at all.
describe('runAgent repeat suppression', () => {
  it('runs an identical call once, however often the planner asks', async () => {
    const call = '{"tool": "echo", "arguments": {"text": "yo"}}';
    const { engine, seen } = fakeEngine([call, call, 'Echoed yo.']);
    const events: AgentEvent[] = [];
    await runAgent(engine, [echoTool], [{ role: 'user', content: 'echo yo' }], cb(events));

    expect(events.filter((e) => e.type === 'tool' && e.status === 'running')).toHaveLength(1);
    expect(events.filter((e) => e.type === 'tool' && e.status === 'done')).toHaveLength(1);
    // Two planning turns (the call, then its suppressed repeat) and the answer —
    // the loop stops planning instead of burning every step on the same call.
    expect(seen).toHaveLength(3);
    expect(seen[2]!.grammar).toBe(false);
  });

  it('tells the model why the repeat produced nothing', async () => {
    const { engine, seen } = fakeEngine(['{"tool": "echo", "arguments": {"text": "yo"}}']);
    await runAgent(engine, [echoTool], [{ role: 'user', content: 'echo yo' }], cb([]));
    expect(
      seen.flatMap((s) => s.messages).find((m) => m.content.includes('this call was already made and it returned')),
    ).toBeDefined();
  });

  it('does not re-fetch the page web_search already read', async () => {
    let fetches = 0;
    const search = defineTool({
      name: 'web_search',
      description: 'search',
      params: z.object({ query: z.string() }),
      label: () => 'Search',
      execute: async (a) =>
        renderSearchTurn(a.query, { url: 'https://news.example.com/ai', text: 'Three headlines.' }, '- Other — https://o.example.com'),
    });
    const fetch = defineTool({
      name: 'web_fetch',
      description: 'fetch',
      params: z.object({ url: z.string() }),
      label: () => 'Fetch',
      execute: async () => {
        fetches++;
        return 'page';
      },
    });
    const { engine, seen } = fakeEngine([
      '{"tool": "web_search", "arguments": {"query": "ai news"}}',
      '{"tool": "web_fetch", "arguments": {"url": "https://news.example.com/ai"}}',
      'Three headlines.',
    ]);
    await runAgent(engine, [search, fetch], [{ role: 'user', content: 'search the web for ai news' }], cb([]));
    expect(fetches).toBe(0);
    // Planning stops there: search, the suppressed fetch, then the answer.
    expect(seen).toHaveLength(3);
    expect(seen[2]!.grammar).toBe(false);
    expect(seen[2]!.messages.some((m) => m.content.includes('the search already read for you'))).toBe(true);
  });

  it('ignores argument key order when deciding what counts as a repeat', async () => {
    const pair = defineTool({
      name: 'pair',
      description: 'pair',
      params: z.object({ a: z.string(), b: z.string() }),
      label: () => 'Pair',
      execute: async () => 'paired',
    });
    const { engine } = fakeEngine([
      '{"tool": "pair", "arguments": {"a": "1", "b": "2"}}',
      '{"tool": "pair", "arguments": {"b": "2", "a": "1"}}',
      '{"respond": true}',
      'ok',
    ]);
    const events: AgentEvent[] = [];
    await runAgent(engine, [pair], [{ role: 'user', content: 'x' }], cb(events));
    expect(events.filter((e) => e.type === 'tool' && e.status === 'done')).toHaveLength(1);
  });

  it('still allows the same tool with genuinely different arguments', async () => {
    const { engine } = fakeEngine([
      '{"tool": "echo", "arguments": {"text": "one"}}',
      '{"tool": "echo", "arguments": {"text": "two"}}',
      '{"respond": true}',
      'echoed both',
    ]);
    const events: AgentEvent[] = [];
    await runAgent(engine, [echoTool], [{ role: 'user', content: 'x' }], cb(events));
    expect(events.filter((e) => e.type === 'tool' && e.status === 'done')).toHaveLength(2);
  });

  it('caps one tool per turn, so near-identical arguments cannot loop either', async () => {
    // A calendar range shifted by a day is a new signature but the same read.
    const { engine } = fakeEngine([
      '{"tool": "echo", "arguments": {"text": "1"}}',
      '{"tool": "echo", "arguments": {"text": "2"}}',
      '{"tool": "echo", "arguments": {"text": "3"}}',
      'ignored',
    ]);
    const events: AgentEvent[] = [];
    await runAgent(engine, [echoTool], [{ role: 'user', content: 'x' }], cb(events));
    expect(events.filter((e) => e.type === 'tool' && e.status === 'done')).toHaveLength(2);
  });

  it('chains two different tools without interference', async () => {
    const lookup = defineTool({
      name: 'lookup',
      description: 'lookup',
      params: z.object({ who: z.string() }),
      label: (a) => `Look up ${a.who}`,
      execute: async () => '+91 98450 12345',
    });
    const { engine } = fakeEngine([
      '{"tool": "lookup", "arguments": {"who": "Arun"}}',
      '{"tool": "echo", "arguments": {"text": "late"}}',
      '{"respond": true}',
      'Texted Arun.',
    ]);
    const events: AgentEvent[] = [];
    await runAgent(engine, [lookup, echoTool], [{ role: 'user', content: 'text Arun' }], cb(events));
    const done = events.filter((e) => e.type === 'tool' && e.status === 'done');
    expect(done.map((e) => e.type === 'tool' && e.name)).toEqual(['lookup', 'echo']);
  });

  it('retries a call that THREW, once', async () => {
    // Caught on the emulator: the calendar read failed because the system
    // provider had just been killed, the planner sensibly tried again, and
    // repeat suppression refused it — turning a recoverable blip into a dead
    // turn. A call that errored produced no result, so a retry is not a repeat.
    let calls = 0;
    const flaky = defineTool({
      name: 'flaky',
      description: 'fails once',
      params: z.object({}),
      label: () => 'Flaky',
      execute: async () => {
        if (++calls === 1) throw new Error('provider died');
        return 'worked the second time';
      },
    });
    const { engine } = fakeEngine([
      '{"tool": "flaky", "arguments": {}}',
      '{"tool": "flaky", "arguments": {}}',
      '{"respond": true}',
      'Got it.',
    ]);
    const events: AgentEvent[] = [];
    await runAgent(engine, [flaky], [{ role: 'user', content: 'x' }], cb(events));
    expect(calls).toBe(2);
    expect(events).toContainEqual({ type: 'tool', name: 'flaky', label: 'Flaky', status: 'error' });
    expect(events).toContainEqual({ type: 'tool', name: 'flaky', label: 'Flaky', status: 'done' });
  });

  it('gives up on a call that fails twice', async () => {
    let calls = 0;
    const broken = defineTool({
      name: 'broken',
      description: 'always fails',
      params: z.object({}),
      label: () => 'Broken',
      execute: async () => {
        calls++;
        throw new Error('nope');
      },
    });
    const { engine } = fakeEngine(['{"tool": "broken", "arguments": {}}']);
    await runAgent(engine, [broken], [{ role: 'user', content: 'x' }], cb([]));
    expect(calls).toBe(2); // one attempt, one retry, then stop
  });

  it('never reopens an action the user denied, even though nothing "ran"', async () => {
    // A denial is a settled answer, not a failure to work around — the retry
    // path must not treat it as one.
    let executed = 0;
    const guarded2 = defineTool({
      name: 'guarded',
      description: 'needs confirmation',
      params: z.object({}),
      label: () => 'Guarded action',
      requiresConfirmation: true,
      execute: async () => {
        executed++;
        return 'did the thing';
      },
    });
    const { engine } = fakeEngine(['{"tool": "guarded", "arguments": {}}']);
    await runAgent(engine, [guarded2], [{ role: 'user', content: 'x' }], cb([], false));
    expect(executed).toBe(0);
  });

  it('tells the answer turn that everything failed, so it cannot invent a result', async () => {
    const boom = defineTool({
      name: 'boom',
      description: 'throws',
      params: z.object({}),
      label: () => 'Boom',
      execute: async () => {
        throw new Error('provider died');
      },
    });
    const { engine, seen } = fakeEngine(['{"tool": "boom", "arguments": {}}']);
    await runAgent(engine, [boom], [{ role: 'user', content: 'x' }], cb([]));
    const answer = finalTurn(seen)[0]!;
    const note = answer.messages[answer.messages.length - 1]!.content;
    expect(note).toMatch(/FAILED/);
    expect(note).toContain('provider died');
  });

  it('names the spent calls in the next planning turn', async () => {
    // The prompt-side half of the same fix: the planner is told, right at the
    // decision point, what it has already done.
    const { engine, seen } = fakeEngine([
      '{"tool": "echo", "arguments": {"text": "yo"}}',
      '{"respond": true}',
      'ok',
    ]);
    await runAgent(engine, [echoTool], [{ role: 'user', content: 'echo yo' }], cb([]));
    const second = planning(seen)[1]!;
    const note = second.messages[second.messages.length - 1]!;
    expect(note.content).toContain('already called echo');
  });
});

describe('runAgent answering', () => {
  it('skips the planning generation entirely for a pleasantry', async () => {
    // The conversational fast path. Planning "hi" cost a 305-token re-prefill
    // (8.1s on the test AVD) to emit {"respond": true} — two thirds of the
    // turn — so a message that is certainly conversation goes straight to the
    // answer. Only ONE generation should reach the engine, and it must be the
    // unconstrained one.
    const { engine, seen } = fakeEngine(['Hello! How can I help?']);
    const events: AgentEvent[] = [];
    await runAgent(engine, [echoTool], [{ role: 'user', content: 'hi' }], cb(events));
    expect(planning(seen)).toHaveLength(0); // no grammar-constrained decision
    expect(finalTurn(seen)).toHaveLength(1);
    expect(events.some((e) => e.type === 'tool')).toBe(false);
    expect(events).toContainEqual({ type: 'token', token: 'Hello! How can I help?' });
  });

  it('still plans when the message only looks conversational', async () => {
    // A greeting with a request stapled to it is a request.
    const { engine, seen } = fakeEngine(['{"respond": true}', 'Nothing today.']);
    await runAgent(
      engine,
      [echoTool],
      [{ role: 'user', content: 'morning! anything on my calendar' }],
      cb([]),
    );
    expect(planning(seen)).toHaveLength(1);
  });

  it('accepts a decision to answer instead of forcing a tool behind it', async () => {
    // There was a recovery phase here that re-planned under a grammar with no
    // `respond` alternative whenever a yes/no probe thought the user had asked
    // for an action. On device it fired on "Thanks that is all for now" and,
    // having no way to emit `respond`, searched the web for "current time".
    // A decision to answer is now final.
    const { engine, seen } = fakeEngine(['{"respond": true}', 'Sure thing.']);
    const events: AgentEvent[] = [];
    // "thanks!" itself is fast-pathed now; use a message that still plans so
    // the assertion about the decision being final is actually exercised.
    await runAgent(
      engine,
      [echoTool],
      [{ role: 'user', content: 'do you think I should learn Kannada first' }],
      cb(events),
    );
    expect(forcedPlan(seen)).toHaveLength(0);
    expect(events.some((e) => e.type === 'tool')).toBe(false);
    expect(planning(seen)).toHaveLength(1); // one decision, no probe
    expect(events).toContainEqual({ type: 'token', token: 'Sure thing.' });
  });

  it('leaves pure conversation alone', async () => {
    const { engine, seen } = fakeEngine(['{"respond": true}', 'Hello!']);
    const events: AgentEvent[] = [];
    await runAgent(engine, [echoTool], [{ role: 'user', content: 'hello' }], cb(events));
    expect(forcedPlan(seen)).toHaveLength(0);
    expect(events.some((e) => e.type === 'tool')).toBe(false);
  });

  it('asks for plain words on the user\'s own message, so the next turn extends the KV cache', async () => {
    // Without a "reply in words" Llama 3.2 3B answered chat with the planner's
    // {"respond": true} (build f3a9b6e, real phone). As a SEPARATE trailing
    // note it broke the next turn's cache hit (~55 tokens a turn); on the
    // message itself, every turn renders the conversation identically.
    const t1 = fakeEngine(['Hello!']);
    await runAgent(t1.engine, [echoTool], [{ role: 'user', content: 'hello' }], cb([]));
    const first = finalTurn(t1.seen)[0]!.messages;
    expect(first[first.length - 1]!.content).toBe('hello' + CHAT_SUFFIX);

    const t2 = fakeEngine(['Good, you?']);
    await runAgent(
      t2.engine,
      [echoTool],
      [
        { role: 'user', content: 'hello' },
        { role: 'assistant', content: 'Hello!' },
        { role: 'user', content: 'how are you' },
      ],
      cb([]),
    );
    const second = finalTurn(t2.seen)[0]!.messages;
    // Turn 2's prompt = turn 1's prompt + turn 1's reply + the new message.
    expect(second.slice(0, first.length)).toEqual(first);
    expect(second.slice(first.length)).toEqual([
      { role: 'assistant', content: 'Hello!' },
      { role: 'user', content: 'how are you' + CHAT_SUFFIX },
    ]);
  });

  it('the planner reads the current request bare', async () => {
    const { engine, seen } = fakeEngine(['{"respond": true}', 'Sure.']);
    await runAgent(engine, [echoTool], [{ role: 'user', content: 'echo yo' }], cb([]));
    expect(seen[0]!.grammar).toBe(true);
    expect(seen[0]!.messages.some((m) => m.content === 'echo yo')).toBe(true);
  });

  it('never shows planner JSON as the reply: holds it back and asks again with the full note', async () => {
    const { engine, seen } = fakeEngine(['{"respond": true}', 'Hi there!']);
    const events: AgentEvent[] = [];
    await runAgent(engine, [echoTool], [{ role: 'user', content: 'hello' }], cb(events));
    const shown = events.flatMap((e) => (e.type === 'token' ? [e.token] : [])).join('');
    expect(shown).toBe('Hi there!');
    expect(seen).toHaveLength(2);
    expect(seen[1]!.messages[seen[1]!.messages.length - 1]!.content).toMatch(/Just reply to what I said/);
  });

  it('a model that keeps answering in JSON gets the apology, never the JSON', async () => {
    const { engine } = fakeEngine(['{"respond": true}']);
    const events: AgentEvent[] = [];
    await runAgent(engine, [echoTool], [{ role: 'user', content: 'hello' }], cb(events));
    const shown = events.flatMap((e) => (e.type === 'token' ? [e.token] : [])).join('');
    expect(shown).not.toMatch(/respond/);
    expect(shown).toMatch(/Sorry/);
  });

  it('asks for a past-tense summary when tools did run', async () => {
    const { engine, seen } = fakeEngine([
      '{"tool": "echo", "arguments": {"text": "yo"}}',
      '{"respond": true}',
      'Echoed yo.',
    ]);
    await runAgent(engine, [echoTool], [{ role: 'user', content: 'echo yo' }], cb([]));
    const answerTurn = finalTurn(seen)[0]!;
    const instruction = answerTurn.messages[answerTurn.messages.length - 1]!.content;
    expect(instruction).toMatch(/Answer my question directly/);
  });

  it('asks for a past-tense summary when a tool CHANGED something', async () => {
    // `mutates` is what separates "I set the alarm for 7" from "the battery is
    // at 100%" — without it, reads came back in the past tense too.
    const mutator = defineTool({
      name: 'mutate',
      description: 'changes something',
      params: z.object({}),
      label: () => 'Mutate',
      mutates: true,
      execute: async () => 'changed it',
    });
    const { engine, seen } = fakeEngine([
      '{"tool": "mutate", "arguments": {}}',
      '{"respond": true}',
      'Done.',
    ]);
    await runAgent(engine, [mutator], [{ role: 'user', content: 'do it' }], cb([]));
    const answerTurn = finalTurn(seen)[0]!;
    expect(answerTurn.messages[answerTurn.messages.length - 1]!.content).toMatch(/past tense/);
  });

  it('never lets the answer turn narrate a refused action', async () => {
    // The worst thing found on device: deny the card, and the reply was
    // "I already scheduled the reminder for 6 pm today."
    const { engine, seen } = fakeEngine([
      '{"tool": "guarded", "arguments": {}}',
      '{"respond": true}',
      'ok',
    ]);
    await runAgent(engine, [guardedTool], [{ role: 'user', content: 'x' }], cb([], false));
    const answerTurn = finalTurn(seen)[0]!;
    const instruction = answerTurn.messages[answerTurn.messages.length - 1]!.content;
    expect(instruction).toMatch(/REFUSED/);
    expect(instruction).toContain('Guarded action');
    expect(instruction).toMatch(/Never say you already did it/);
  });

  it('emits the completion text when no tokens streamed', async () => {
    // Verified on device: a turn set an alarm correctly, then the final
    // generation resolved in 638ms having streamed nothing, so the user saw a
    // chip and no reply. The returned text is the source of truth.
    const engine: Engine = {
      load: async () => {},
      stop: async () => {},
      unload: async () => {},
      generate: async (_m, _onToken, opts) => ({
        // Planning decides to answer; the final turn returns text but never
        // invokes the token callback.
        text: opts?.grammar ? '{"respond": true}' : 'All done.',
        toolCalls: [],
      }),
    };
    const events: AgentEvent[] = [];
    await runAgent(engine, [echoTool], [{ role: 'user', content: 'hi' }], cb(events));
    expect(events).toContainEqual({ type: 'token', token: 'All done.' });
  });

  it('falls back to the tool results when the model returns nothing at all', async () => {
    let turn = 0;
    const engine: Engine = {
      load: async () => {},
      stop: async () => {},
      unload: async () => {},
      generate: async (_m, _onToken, opts) => {
        if (!opts?.grammar) return { text: '   ', toolCalls: [] }; // empty answer
        turn++;
        return {
          text: turn === 1 ? '{"tool": "echo", "arguments": {"text": "yo"}}' : '{"respond": true}',
          toolCalls: [],
        };
      },
    };
    const events: AgentEvent[] = [];
    await runAgent(engine, [echoTool], [{ role: 'user', content: 'echo yo' }], cb(events));
    // A turn that changed something must never end silently.
    expect(events).toContainEqual({ type: 'token', token: 'echoed: yo' });
  });

  it('apologizes rather than going silent when nothing ran and nothing generated', async () => {
    const engine: Engine = {
      load: async () => {},
      stop: async () => {},
      unload: async () => {},
      generate: async (_m, _onToken, opts) => ({
        text: opts?.grammar ? (opts.grammar.includes('toolcall') ? '{"respond": true}' : 'no') : '',
        toolCalls: [],
      }),
    };
    const events: AgentEvent[] = [];
    await runAgent(engine, [echoTool], [{ role: 'user', content: 'hi' }], cb(events));
    const tokens = events.filter((e) => e.type === 'token');
    expect(tokens).toHaveLength(1);
    expect(tokens[0]).toMatchObject({ token: expect.stringMatching(/could not put a reply/) });
  });

  it('generates nothing at all once the user stops generation', async () => {
    const signal = { aborted: true };
    const { engine, seen } = fakeEngine(['{"tool": "echo", "arguments": {"text": "yo"}}', 'x']);
    const events: AgentEvent[] = [];
    await runAgent(engine, [echoTool], [{ role: 'user', content: 'echo yo' }], {
      ...cb(events),
      signal,
    });
    expect(seen).toHaveLength(0); // aborted before the first plan
    expect(events).toHaveLength(0);
  });
});

// Tool output is bounded in TOKENS, not characters or rows. The failure this
// guards against is silent: an oversized result pushes the prompt past n_ctx,
// ctx_shift discards from the FRONT (llama.rn pins n_keep at 0), and the model
// keeps emitting grammar-valid tool calls chosen from a catalog it can no
// longer see. Nothing in the corpus can catch that — the fixture engine has no
// context window — so it is pinned here instead.
describe('tool result bounding', () => {
  it('leaves a result that already fits completely alone', () => {
    const small = 'Alarm set for 7:00 AM.';
    expect(clampResult(small, 320)).toBe(small);
  });

  it('cuts an oversized result down to its budget', () => {
    // A real page through web_fetch's 4000-char slice measured 1043 Qwen3
    // tokens — more than a whole turn has to spend.
    const page = 'lorem ipsum dolor sit amet '.repeat(200);
    const out = clampResult(page, 320);
    expect(out.length).toBeLessThan(page.length);
    expect(approxTokens(out)).toBeLessThan(420);
  });

  it('marks the cut so the model cannot present a fragment as the whole page', () => {
    const page = 'x '.repeat(5000);
    expect(clampResult(page, 320)).toContain('truncated');
  });

  it('never cuts a result to nothing, however exhausted the budget', () => {
    // Budget already overspent by earlier calls in the same turn.
    const out = clampResult('word '.repeat(400), -500);
    expect(out.length).toBeGreaterThan(100);
  });

  it('over-estimates tokens rather than under-estimating them', () => {
    // Real Qwen3 measures 3.84 chars/token on web text; a LOW divisor makes the
    // budget an under-spend. Erring the other way would defeat the clamp.
    const text = 'a'.repeat(300);
    expect(approxTokens(text)).toBeGreaterThanOrEqual(100);
  });
});

describe('runAgent — post-tool planning skip', () => {
  // A terminal action: one success satisfies a single ask.
  const alarm = (run: () => Promise<string> = async () => 'Alarm set for 7:00.') =>
    defineTool({
      name: 'set_alarm',
      description: 'set an alarm',
      params: z.object({ hour: z.number() }),
      label: (a) => `Set alarm ${a.hour}`,
      requiresConfirmation: true,
      mutates: true,
      terminal: true,
      execute: run,
    });
  // A terminal READ: its result is the answer, unless the ask was an action.
  const calendar = defineTool({
    name: 'list_calendar_events',
    description: 'read the calendar',
    params: z.object({}),
    label: () => 'Read calendar',
    terminal: true,
    execute: async () => 'Dentist at 4pm.',
  });
  // Not terminal: its result feeds the next call.
  const contacts = defineTool({
    name: 'search_contacts',
    description: 'find a person',
    params: z.object({ query: z.string() }),
    label: (a) => `Search ${a.query}`,
    execute: async () => 'Arun: +91 98450 12345',
  });

  const SET = '{"tool": "set_alarm", "arguments": {"hour": 7}}';
  const RESPOND = '{"respond": true}';
  const user = (content: string) => [{ role: 'user' as const, content }];

  it('answers straight after a successful terminal call on a single ask', async () => {
    // The whole point: plan → tool → answer. The second plan's only possible
    // output here is {"respond": true}, a full generation spent to say so.
    const { engine, seen } = fakeEngine([SET, 'Done — alarm set for 7.']);
    const events: AgentEvent[] = [];
    Trace.setEnabled(true);
    Trace.clear();
    try {
      await runAgent(engine, [alarm()], user('set an alarm for 7am'), cb(events));
      expect(Trace.list().some((e) => /skipped post-tool planning/.test(e.label))).toBe(true);
    } finally {
      Trace.setEnabled(false);
    }
    expect(planning(seen)).toHaveLength(1);
    expect(finalTurn(seen)).toHaveLength(1);
    expect(events).toContainEqual({ type: 'token', token: 'Done — alarm set for 7.' });
    // The answer still sees the result it is reporting on.
    const answerPrompt = finalTurn(seen)[0]!.messages;
    expect(answerPrompt.some((m) => m.content.includes('Alarm set for 7:00.'))).toBe(true);
  });

  it('plans again after a DENIED terminal call', async () => {
    // A refusal is not a satisfied request: the planner gets the chance to
    // respond (ask what they want instead) rather than the turn ending as if
    // the action had happened.
    const { engine, seen } = fakeEngine([SET, RESPOND, 'OK, I did not set it.']);
    await runAgent(engine, [alarm()], user('set an alarm for 7am'), cb([], false));
    expect(planning(seen)).toHaveLength(2);
  });

  it('plans again after a terminal call that THREW', async () => {
    // A failure may be fixed by a retry or a different tool; only the planner
    // can decide that.
    const failing = alarm(async () => {
      throw new Error('clock app missing');
    });
    const { engine, seen } = fakeEngine([SET, RESPOND, 'Sorry, that failed.']);
    await runAgent(engine, [failing], user('set an alarm for 7am'), cb([]));
    expect(planning(seen)).toHaveLength(2);
  });

  it('plans again after a NON-terminal call', async () => {
    // search_contacts finds the number; texting it would be the next decision.
    const { engine, seen } = fakeEngine([
      '{"tool": "search_contacts", "arguments": {"query": "Arun"}}',
      RESPOND,
      'Arun is +91 98450 12345.',
    ]);
    await runAgent(engine, [contacts], user("what's Arun's number"), cb([]));
    expect(planning(seen)).toHaveLength(2);
  });

  it('plans again when the request carries more than one ask', async () => {
    // The alarm is set; skipping here would drop the reminder silently and
    // leave the unconstrained answer free to claim both.
    const { engine, seen } = fakeEngine([SET, RESPOND, 'Alarm set.']);
    await runAgent(engine, [alarm()], user('set an alarm for 7 and remind me at 8'), cb([]));
    expect(planning(seen)).toHaveLength(2);
  });

  it('ends on a terminal READ only when the request names no action', async () => {
    const READ = '{"tool": "list_calendar_events", "arguments": {}}';
    const asked = fakeEngine([READ, 'Dentist at 4pm.']);
    await runAgent(asked.engine, [calendar], user("what's on my calendar tomorrow"), cb([]));
    expect(planning(asked.seen)).toHaveLength(1);

    // One ask, no conjunction — but the read is only the first step of it.
    const relay = fakeEngine([READ, RESPOND, 'Here is your schedule.']);
    await runAgent(relay.engine, [calendar], user('email Priya my schedule for tomorrow'), cb([]));
    expect(planning(relay.seen)).toHaveLength(2);
  });
});

describe('openingPrompt — what the composer prefills while the user types', () => {
  // The speculative prefill is worth exactly as much as this equality: a
  // prompt that differs by one byte from the turn's first generation warms a
  // prefix the turn then misses, and nothing reports it.
  const now = new Date(2026, 7, 12, 9, 15);
  const noop = { onEvent: () => {}, confirm: async () => true };

  it('is byte-identical to the first planning prompt', async () => {
    const history = [{ role: 'user' as const, content: 'echo hello please' }];
    const { engine, seen } = fakeEngine(['{"respond": true}', 'Hello.']);
    await runAgent(engine, [echoTool], history, noop, now);
    expect(seen[0]!.grammar).toBe(true);
    expect(seen[0]!.messages).toEqual(openingPrompt([echoTool], history, now));
  });

  it('is byte-identical to the answer prompt on a fast-pathed turn', async () => {
    const history = [{ role: 'user' as const, content: 'thanks' }];
    const { engine, seen } = fakeEngine(['You are welcome.']);
    await runAgent(engine, [echoTool], history, noop, now);
    expect(seen).toHaveLength(1);
    expect(seen[0]!.grammar).toBe(false);
    expect(seen[0]!.messages).toEqual(openingPrompt([echoTool], history, now));
  });
});

describe('cold agent prefix (first message after a model load)', () => {
  const echo = echoTool;
  const cb = { onEvent: () => {}, confirm: async () => true };
  const SHORT = /^You are Whisper, a friendly/;

  it('answers a greeting behind the short chat prefix while the agent prefix is cold', async () => {
    const { engine, seen } = fakeEngine(['Hey!']);
    engine.prefixCached = () => false;
    await runAgent(engine, [echo], [{ role: 'user', content: 'Hi' }], cb);
    expect(seen).toHaveLength(1);
    expect(seen[0]!.messages[0]!.content).toMatch(SHORT);
    expect(seen[0]!.messages[0]!.content.length).toBeLessThan(400);
  });

  it('shares the agent prefix once it is cached, so the cache is not split', async () => {
    const { engine, seen } = fakeEngine(['Hey!']);
    engine.prefixCached = (sys) => sys === agentPrefix([echo])[0]!.content;
    await runAgent(engine, [echo], [{ role: 'user', content: 'Hi' }], cb);
    expect(seen[0]!.messages[0]).toEqual(agentPrefix([echo])[0]);
  });

  it('always plans behind the full agent prefix, cold or not', async () => {
    const { engine, seen } = fakeEngine(['{"respond": true}', 'ok']);
    engine.prefixCached = () => false;
    await runAgent(engine, [echo], [{ role: 'user', content: 'echo yo' }], cb);
    expect(seen[0]!.grammar).toBe(true);
    expect(seen[0]!.messages[0]).toEqual(agentPrefix([echo])[0]);
  });

  it('renders the same cold opening prompt the turn will send', async () => {
    const { engine, seen } = fakeEngine(['Hey!']);
    engine.prefixCached = () => false;
    const history = [{ role: 'user' as const, content: 'Hi' }];
    const opening = openingPrompt([echo], history, new Date(), engine);
    await runAgent(engine, [echo], history, cb);
    expect(seen[0]!.messages).toEqual(opening);
  });
});
