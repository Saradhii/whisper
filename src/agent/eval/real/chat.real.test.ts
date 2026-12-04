// A real conversation through the real agent loop and the real GGUF, checking
// the one thing the user sees first: every reply is WORDS.
//
// WHY THIS EXISTS
// Build f3a9b6e (2026-12-04) answered every chat message with the planner's
// raw JSON — {"respond": true} — on a real phone. Every unit test was green
// (the fake engine replies whatever it is told to), the latency bench was
// green (it counted the 6 decoded tokens and never read them), and the
// emulator smoke test was green (it timed the reply and never read it). This
// suite reads the replies.
//
// It also records how many prompt tokens each turn evaluated, in ONE
// continuing conversation on ONE sequence — the phone's shape — so a change
// that breaks the KV cache between turns shows up as a jump here.
//
//   WHISPER_EVAL_MODEL=… npx vitest run --config vitest.real.config.ts chat.real
//   CHAT_OUT=/path/report.txt   where the per-turn table goes (console is quiet)
import fs from 'fs';
import os from 'os';
import path from 'path';

import { beforeAll, describe, expect, it } from 'vitest';

import { runAgent } from '@/src/agent/loop';
import { agentPrefix } from '@/src/agent/prompt';
import type { AgentMessage, ChatMessage, Engine, GenerateResult } from '@/src/engines/types';

import { looksLikeDecision } from '../../parse';
import { ALL_SCENARIOS } from '../scenarios';
import { buildFakeTools } from '../tools';
import type { World } from '../types';
import { availability, loadRealModel, type RealModel } from './model';

/** Chat, a known fact, small talk, one tool request, then chat again — the
 *  mix in the user's own screenshots. `must` is a substring the reply needs. */
const CONVERSATION: { user: string; must?: RegExp }[] = [
  { user: 'Hello' },
  { user: 'How is it going' },
  { user: "What's the capital of France?", must: /paris/i },
  { user: 'Tell me one fun fact about octopuses' },
  { user: 'How much battery do I have left?', must: /\d\s?%/ },
  { user: 'thanks!' },
  { user: 'Who developed you?' },
];

const OUT = process.env.CHAT_OUT ?? path.join(os.tmpdir(), 'whisper-chat-real.txt');

type Turn = { user: string; reply: string; prefill: number[]; decode: number[] };

function countingEngine(model: RealModel, gens: { prefill: number; decode: number }[]): Engine {
  return {
    load: async () => {},
    stop: async () => {},
    unload: async () => {},
    generate: async (messages: AgentMessage[], onToken, opts): Promise<GenerateResult> => {
      const before = model.usage();
      const text = await model.complete(
        messages.map((m) => ({ role: m.role, content: m.content })),
        {
          ...(opts?.grammar ? { grammar: opts.grammar } : {}),
          maxTokens: opts?.maxTokens,
          temperature: opts?.temperature ?? 0.7,
          seed: 7,
          disableThinking: opts?.disableThinking,
          onToken: (t) => {
            if (!opts?.grammar) onToken(t);
          },
        },
      );
      const after = model.usage();
      gens.push({ prefill: after.input - before.input, decode: after.output - before.output });
      return { text, toolCalls: [] };
    },
  };
}

const avail = availability();
const describeReal = avail.ok ? describe : describe.skip;
if (!avail.ok) console.warn(`[chat.real] skipped — ${avail.reason}`);

describeReal('a real conversation (every reply must be words)', () => {
  let model: RealModel;
  const turns: Turn[] = [];

  beforeAll(async () => {
    model = await loadRealModel();
    const scenario = ALL_SCENARIOS.find((s) => s.id === 'dev-battery')!;
    const now = new Date(scenario.now);
    const tools = buildFakeTools(structuredClone(scenario.world) as World, now);
    // What the app does at load: the agent prefix, evaluated once.
    await model.reset();
    await model.complete(
      agentPrefix(tools).map((m) => ({ role: m.role, content: m.content })),
      { maxTokens: 1, temperature: 0, disableThinking: true },
    );
    const history: ChatMessage[] = [];
    for (const { user } of CONVERSATION) {
      history.push({ role: 'user', content: user });
      const gens: { prefill: number; decode: number }[] = [];
      let reply = '';
      await runAgent(
        countingEngine(model, gens),
        tools,
        history,
        {
          onEvent: (e) => {
            if (e.type === 'token') reply += e.token;
          },
          confirm: async () => true,
        },
        now,
      );
      reply = reply.trim();
      history.push({ role: 'assistant', content: reply });
      turns.push({ user, reply, prefill: gens.map((g) => g.prefill), decode: gens.map((g) => g.decode) });
    }
    const lines = turns.map(
      (t) =>
        `| ${t.user} | ${t.prefill.join('+')} | ${t.decode.join('+')} | ${t.reply.replace(/\n/g, ' ').slice(0, 90)} |`,
    );
    fs.writeFileSync(
      OUT,
      [`model: ${path.basename(process.env.WHISPER_EVAL_MODEL ?? '')}`, '| user | prefill tok | decode tok | reply |', '|---|---|---|---|', ...lines, ''].join('\n'),
    );
  }, 3_600_000);

  it.each(CONVERSATION.map((c, i) => [i, c.user] as const))('turn %i "%s" is answered in words', (i) => {
    const t = turns[i]!;
    expect(t.reply, `reply to "${t.user}"`).not.toBe('');
    expect(looksLikeDecision(t.reply), `reply to "${t.user}" was planner JSON: ${t.reply}`).toBe(false);
    const must = CONVERSATION[i]!.must;
    if (must) expect(t.reply).toMatch(must);
  });
});
