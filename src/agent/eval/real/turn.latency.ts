// End-to-end TURN latency on the host: the real agent loop, the real GGUF, the
// app's full tool registry, CPU only at the phone's thread count and batch.
//
//   npm run bench:turn
//   BENCH_REPEATS=3 npm run bench:turn         median of N
//   BENCH_ONLY=chat-greeting,alarm-7-tomorrow  a subset
//   BENCH_OUT=/path/report.json                where the JSON goes
//
// WHAT TRANSFERS AND WHAT DOES NOT
// Token counts transfer to a phone exactly: same weights, same template, same
// longest-common-prefix reuse rule (node-llama-cpp and llama.rn both keep the
// matching prefix and evaluate the rest). The `prefill` column is the number to
// optimize and the number to compare across changes.
//
// Milliseconds are for THIS machine. On the 4-vCPU cloud container this was
// written on, Q4_K prefill runs at ~185 tok/s at 4 threads — close to the
// docs' estimate for an 8 GB Snapdragon-class phone (~3x the test AVD's 63) —
// while decode is SLOWER than a phone (8-12 vs 16-17 tok/s on the AVD). Treat
// times as a stand-in for a mid/high-end phone, never as the product's numbers.
//
// THE SESSION IT SIMULATES
// One model, one context, one sequence for the whole run — the phone's shape.
// Before the first scenario the system prefix is evaluated once, which is what
// the app's prewarm or prefix snapshot leaves in the cache, and that cost is
// reported on its own row. Every scenario uses the FULL tool registry, because
// the app always renders all of them and a per-scenario subset would change the
// prefix and fake a cold start on every row. Scenarios then run back to back,
// so each one's first generation is measured against what the previous one
// left in the cache — exactly as consecutive turns are on device.
//
// TTFT is the user's: from the moment the turn starts to the first token of
// the streamed answer. That includes every planning generation and every tool,
// because the app cannot show anything before the plan finishes.
import fs from 'fs';
import os from 'os';
import path from 'path';

import { afterAll, beforeAll, describe, it } from 'vitest';

import { openingPrompt, runAgent } from '@/src/agent/loop';
import { agentPrefix } from '@/src/agent/prompt';
import type { AgentMessage, ChatMessage, Engine, GenerateResult } from '@/src/engines/types';

import { ALL_SCENARIOS } from '../scenarios';
import { buildFakeTools } from '../tools';
import type { World } from '../types';
import { availability, loadRealModel, type RealModel } from './model';

/** Representative turn shapes: fast-pathed chat, chat that still plans, one
 *  read tool, one write tool, a two-tool chain, and web search. */
const DEFAULT_SET = [
  'chat-greeting',
  'chat-acknowledgement',
  'chat-known-fact',
  'chat-how-long-eggs',
  'dev-battery',
  'alarm-7-tomorrow',
  'cal-list-tomorrow',
  'rem-in-an-hour',
  'multi-contact-then-sms',
  'web-search-fact',
];

const REPEATS = Math.max(1, Number(process.env.BENCH_REPEATS ?? 1));
const ONLY = process.env.BENCH_ONLY?.split(',').map((s) => s.trim()).filter(Boolean);
const OUT = process.env.BENCH_OUT ?? path.join(os.tmpdir(), 'whisper-turn-bench.json');
const SEED = 7;
/** Simulate the composer's speculative prefill (app/index.tsx): before each
 *  turn, evaluate `openingPrompt` for the request the user is about to send,
 *  as the pause before tapping send would. The prefill is NOT counted in the
 *  turn — that is the point — and is reported on its own. */
const DRAFT_PREFILL = process.env.BENCH_DRAFT_PREFILL === '1';

type Gen = {
  phase: 'plan' | 'answer';
  prefill: number;
  decode: number;
  ttftMs: number;
  totalMs: number;
};

type TurnRow = {
  id: string;
  user: string;
  plans: number;
  tools: number;
  prefill: number;
  decode: number;
  ttftMs: number;
  totalMs: number;
  gens: Gen[];
  answer: string;
};

const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]!;

function timedEngine(model: RealModel, sink: Gen[], onFirstAnswerToken: () => void): Engine {
  return {
    load: async () => {},
    stop: async () => {},
    unload: async () => {},
    generate: async (messages: AgentMessage[], onToken, opts): Promise<GenerateResult> => {
      const phase = opts?.grammar ? 'plan' : 'answer';
      const before = model.usage();
      const t0 = performance.now();
      let first = 0;
      const text = await model.complete(
        messages.map((m) => ({ role: m.role, content: m.content })),
        {
          ...(opts?.grammar ? { grammar: opts.grammar } : {}),
          maxTokens: opts?.maxTokens,
          temperature: opts?.temperature ?? 0.7,
          seed: SEED,
          disableThinking: opts?.disableThinking,
          onToken: (t) => {
            if (!first && t) {
              first = performance.now() - t0;
              if (phase === 'answer') onFirstAnswerToken();
            }
            if (phase === 'answer') onToken(t);
          },
        },
      );
      const totalMs = performance.now() - t0;
      const after = model.usage();
      sink.push({
        phase,
        prefill: after.input - before.input,
        decode: after.output - before.output,
        ttftMs: first || totalMs,
        totalMs,
      });
      return { text, toolCalls: [] };
    },
  };
}

async function runTurn(model: RealModel, id: string): Promise<TurnRow[]> {
  const scenario = ALL_SCENARIOS.find((s) => s.id === id);
  if (!scenario) throw new Error(`no scenario ${id}`);
  const now = new Date(scenario.now);
  const world: World = structuredClone(scenario.world);
  const tools = buildFakeTools(world, now);
  const history: ChatMessage[] = [];
  const rows: TurnRow[] = [];
  for (const turn of scenario.turns) {
    history.push({ role: 'user', content: turn.user });
    const gens: Gen[] = [];
    const answers = [...turn.confirmations];
    if (DRAFT_PREFILL) {
      // The app prewarms with no chat_template_kwargs, so the generation
      // prompt differs from the turn's only after the assistant header.
      await model.complete(
        openingPrompt(tools, history, now).map((m) => ({ role: m.role, content: m.content })),
        { maxTokens: 1, temperature: 0 },
      );
    }
    let ttft = 0;
    let toolsRun = 0;
    let answer = '';
    const t0 = performance.now();
    const engine = timedEngine(model, gens, () => {
      if (!ttft) ttft = performance.now() - t0;
    });
    await runAgent(
      engine,
      tools,
      history,
      {
        onEvent: (e) => {
          if (e.type === 'tool' && e.status === 'running') toolsRun++;
          if (e.type === 'token') answer += e.token;
        },
        confirm: async () => (answers.length ? answers.shift()! : true),
      },
      now,
    );
    const totalMs = performance.now() - t0;
    history.push({ role: 'assistant', content: answer });
    rows.push({
      id,
      user: turn.user,
      plans: gens.filter((g) => g.phase === 'plan').length,
      tools: toolsRun,
      prefill: gens.reduce((a, g) => a + g.prefill, 0),
      decode: gens.reduce((a, g) => a + g.decode, 0),
      ttftMs: ttft || totalMs,
      totalMs,
      gens,
      answer: answer.trim(),
    });
  }
  return rows;
}

const avail = availability();
const describeReal = avail.ok ? describe : describe.skip;
if (!avail.ok) console.warn(`[bench:turn] skipped — ${avail.reason}`);

describeReal('turn latency (host stand-in for a phone)', () => {
  let model: RealModel;
  beforeAll(async () => {
    model = await loadRealModel();
  }, 600_000);
  afterAll(async () => model?.dispose());

  it('measures', { timeout: 7_200_000 }, async () => {
    const ids = ONLY ?? DEFAULT_SET;

    // The prefix the app prewarms (or restores from its snapshot) at launch.
    const tools = buildFakeTools(structuredClone(ALL_SCENARIOS[0]!.world), new Date());
    await model.reset();
    const before = model.usage();
    const t0 = performance.now();
    await model.complete(agentPrefix(tools).map((m) => ({ role: m.role, content: m.content })), {
      maxTokens: 1,
      temperature: 0,
      disableThinking: true,
    });
    const prewarm = { tokens: model.usage().input - before.input, ms: performance.now() - t0 };

    const runs: TurnRow[][] = [];
    for (let r = 0; r < REPEATS; r++) {
      const rows: TurnRow[] = [];
      for (const id of ids) rows.push(...(await runTurn(model, id)));
      runs.push(rows);
    }

    // Median across repeats, per turn position.
    const rows = runs[0]!.map((row, i) => ({
      ...row,
      ttftMs: median(runs.map((rs) => rs[i]!.ttftMs)),
      totalMs: median(runs.map((rs) => rs[i]!.totalMs)),
    }));

    const fmt = (ms: number) => (ms / 1000).toFixed(2);
    const lines = [
      `threads=${process.env.WHISPER_EVAL_THREADS ?? 'default'} batch=${process.env.WHISPER_EVAL_BATCH ?? 'default'} repeats=${REPEATS} draft-prefill=${DRAFT_PREFILL ? 'on' : 'off'}`,
      `prewarm (system prefix, once per launch without a snapshot): ${prewarm.tokens} tok, ${fmt(prewarm.ms)} s`,
      '',
      '| scenario | user | plans | tools | prefill tok | decode tok | TTFT s | total s |',
      '|---|---|---|---|---|---|---|---|',
      ...rows.map(
        (r) =>
          `| ${r.id} | ${r.user.slice(0, 40).replace(/\|/g, '/')} | ${r.plans} | ${r.tools} | ${r.prefill} | ${r.decode} | ${fmt(r.ttftMs)} | ${fmt(r.totalMs)} |`,
      ),
      `| **mean** | | ${(rows.reduce((a, r) => a + r.plans, 0) / rows.length).toFixed(2)} | | ${Math.round(rows.reduce((a, r) => a + r.prefill, 0) / rows.length)} | ${Math.round(rows.reduce((a, r) => a + r.decode, 0) / rows.length)} | ${fmt(rows.reduce((a, r) => a + r.ttftMs, 0) / rows.length)} | ${fmt(rows.reduce((a, r) => a + r.totalMs, 0) / rows.length)} |`,
    ];
    console.log('\n' + lines.join('\n') + '\n');
    fs.writeFileSync(OUT, JSON.stringify({ prewarm, rows, runs }, null, 2));
    console.log(`[bench:turn] wrote ${OUT}`);
  });
});
