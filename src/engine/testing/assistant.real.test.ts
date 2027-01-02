// The shipping assistant against the shipping model, on this computer.
//
//   cd modules/whisper-engine/host && gradle installDist
//   WHISPER_MODEL=/path/to/gemma-4-E2B-it.litertlm npm run test:model
//
// Other models can be measured the same way: WHISPER_FORMAT says how they write
// (gemma4, qwen3, qwen35, lfm25, lfm3 or minicpm5), WHISPER_VISION=0 is for those that
// cannot see.
//
// WHISPER_FRESH=1 starts a new engine for every chat, which models with a running
// state need (see `copies` in TextEngine.kt). It is slow, so WHISPER_SHARE=1/3 runs every third conversation from the first.
//
// Needs JDK 25 on JAVA_HOME. Every reply is printed: read them, because a
// passing check says the right thing happened, not that it was said well.
import path from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { Assistant } from '../assistant';
import * as chatml from '../chatml';
import { format as gemma4, type PromptFormat } from '../format';
import type { ToolName } from '../tools';
import { fakePhone } from './fakePhone';
import { missing, startHost } from './host';
import { CONVERSATIONS, EVERYDAY, LOOKUPS, MESSY, NOW, SCENARIOS, UNSEEN, type Scenario } from './scenarios';

const PICTURE = path.join(__dirname, 'shapes.jpg');

const FORMATS: Record<string, PromptFormat> = {
  gemma4,
  qwen3: chatml.qwen3,
  qwen35: chatml.qwen35,
  lfm25: chatml.lfm25,
  lfm3: chatml.lfm3,
  minicpm5: chatml.minicpm5,
};
const formatName = process.env.WHISPER_FORMAT ?? 'gemma4';
if (!FORMATS[formatName]) throw new Error(`WHISPER_FORMAT must be one of ${Object.keys(FORMATS).join(', ')}`);
const vision = process.env.WHISPER_VISION !== '0';
const threads = Number(process.env.WHISPER_THREADS ?? 4);

const fresh = process.env.WHISPER_FRESH === '1';
const [share, shares] = (process.env.WHISPER_SHARE ?? '1/1').split('/').map(Number) as [number, number];
const mine = (_: unknown, i: number) => i % shares === share - 1;
const LONG = fresh ? 3_600_000 : 900_000;

const why = missing();
if (why) console.log(`Skipping the real model: ${why}`);

const median = (v: number[]) => [...v].sort((a, b) => a - b)[Math.floor(v.length / 2)] ?? 0;

/** Small models get stuck and say the same thing until they run out of room. */
function goesRound(text: string): boolean {
  const seen = new Map<string, number>();
  for (const part of text.split(/[.!?\n]+/).map((x) => x.trim().toLowerCase())) {
    if (part.length < 12) continue;
    seen.set(part, (seen.get(part) ?? 0) + 1);
    if (seen.get(part)! >= 3) return true;
  }
  return false;
}

describe.skipIf(why)('the real model', () => {
  let native = why ? null! : startHost();
  const phone = fakePhone(() => NOW);
  let assistant = new Assistant(native, phone.device, () => NOW, FORMATS[formatName]);
  const speeds: { read: number; wrote: number }[] = [];
  const rows: { group: string; ok: boolean; seen: number; total: number }[] = [];
  // The same answer every time, unless WHISPER_TEMPERATURE asks for the app's own (0.7).
  const temperature = Number(process.env.WHISPER_TEMPERATURE ?? 0);
  // WHISPER_ONLY=alarm,torch runs just the requests that contain a word.
  const only = process.env.WHISPER_ONLY?.split(',').map((w) => w.trim().toLowerCase());
  const wanted = (s: Scenario) => !only || only.some((w) => s.say.toLowerCase().includes(w));

  async function load() {
    const modelPath = process.env.WHISPER_MODEL!;
    const t = Date.now();
    const info = await assistant.load(
      { modelPath, cacheDir: process.env.WHISPER_CACHE ?? '/tmp/whisper-model-cache', backend: 'cpu', threads, vision, copies: !fresh, contextTokens: Number(process.env.WHISPER_CONTEXT ?? 4096) },
      { style: temperature ? { temperature, maxTokens: 1024 } : { temperature: 0, topK: 1, maxTokens: 512 } },
    );
    return `loaded on ${info.backend}: weights ${info.ms} ms, ready ${Date.now() - t} ms`;
  }

  let used = false;
  /** A new, empty chat; in a new process when WHISPER_FRESH asks for it. */
  async function newChat() {
    if (!fresh) return assistant.openChat([]);
    if (used) {
      native.kill();
      native = startHost();
      assistant = new Assistant(native, phone.device, () => NOW, FORMATS[formatName]);
      await load();
    }
    used = true;
  }

  beforeAll(async () => console.log(await load()), 300_000);

  afterAll(async () => {
    const line = (group: string) => {
      const r = rows.filter((x) => x.group === group);
      const right = r.filter((x) => x.ok).length;
      return `${group.padEnd(12)} ${right}/${r.length} right · first response ${median(r.map((x) => x.seen))} ms · done ${median(r.map((x) => x.total))} ms (medians)`;
    };
    console.log(['', ...[...new Set(rows.map((r) => r.group))].map(line)].join('\n'));
    const rate = (key: 'read' | 'wrote') => median(speeds.map((x) => x[key])).toFixed(0);
    console.log(`reads ${rate('read')} and writes ${rate('wrote')} tokens a second (medians)`);
    const memory = native.memory();
    if (memory) console.log(`memory: ${memory.peak} MB at most, ${memory.own} MB of it not the model file`);
    await assistant.unload().catch(() => {});
    native.kill();
  }, 60_000);

  async function run(s: Scenario, group: string): Promise<void> {
    phone.done.length = 0;
    phone.web.page = s.web ?? phone.web.page;
    const t = Date.now();
    let seen = -1;
    const mark = () => {
      if (seen < 0) seen = Date.now() - t;
    };
    const reply = await assistant.ask(s.say, {
      onText: mark,
      onIntent: mark,
      onTool: mark,
      confirm: async () => (mark(), true),
    });
    const total = Date.now() - t;
    for (const step of reply.steps) {
      if (step.kind !== 'model' || step.stats.outputTokens < 8) continue;
      const { inputTokens, inputMs, outputTokens, totalMs } = step.stats;
      speeds.push({ read: (inputTokens / inputMs) * 1000, wrote: (outputTokens / (totalMs - inputMs)) * 1000 });
    }
    const want = Object.entries(s.does ?? {}) as [ToolName, (i: unknown) => boolean][];
    const did = phone.done.filter((d) => !s.or?.includes(d.name));
    const usedOther = phone.done.some((d) => s.or?.includes(d.name));
    const problems = [
      ...want
        .filter(([name, check]) => !phone.done.some((d) => d.name === name && check(d.input)))
        .filter(() => !(usedOther && want.length === 1))
        .map(([name]) => `should ${name}`),
      ...did.filter((d) => !want.some(([name]) => name === d.name)).map((d) => `should not ${d.name}`),
      ...(reply.text.trim() ? [] : ['said nothing']),
      ...(goesRound(reply.text) ? ['goes round in circles'] : reply.cut ? ['never comes to an end'] : []),
      ...(s.reply && !s.reply.test(reply.text) ? [`reply should match ${s.reply}`] : []),
      ...(s.not?.test(reply.text) ? [`reply should not match ${s.not}`] : []),
      ...(/<\||\|>|tool_call|<\/?think/.test(reply.text) ? ['markers in the reply'] : []),
    ];
    rows.push({ group, ok: !problems.length, seen, total });
    const wrong = reply.steps.flatMap((x) => (x.kind === 'tool' && !phone.done.some((d) => d.name === x.name) ? [`${x.name}${JSON.stringify(x.args)}`] : []));
    const did_ = phone.done.map((d) => `${d.name}${JSON.stringify(d.input)}`).join(' ');
    console.log(
      `${problems.length ? 'BAD' : 'ok '} ${String(seen).padStart(5)} ${String(total).padStart(5)} ms  ${s.say}\n` +
        `      ${did_ ? `[${did_}] ` : ''}→ ${reply.text.replace(/\n/g, ' ⏎ ')}${problems.length ? `\n      !! ${problems.join('; ')}${wrong.length ? ` (asked for, but not run: ${wrong.join(' ')})` : ''}` : ''}`,
    );
  }

  it('handles one-off requests', async () => {
    for (const s of SCENARIOS.filter(wanted).filter(mine)) {
      await newChat();
      await run(s, Object.keys(s.does ?? {}).length ? 'phone' : 'chat');
    }
    const wrong = rows.filter((r) => !r.ok).length;
    expect(wrong).toBeLessThanOrEqual(3);
  }, LONG);

  it('handles requests the instructions were not chosen for', async () => {
    const before = rows.length;
    for (const s of UNSEEN.filter(wanted).filter(mine)) {
      await newChat();
      await run(s, 'unseen');
    }
    expect(rows.slice(before).filter((r) => !r.ok).length).toBeLessThanOrEqual(UNSEEN.length / 4);
  }, LONG);

  it('keeps track of a conversation', async () => {
    const before = rows.length;
    for (const c of CONVERSATIONS.filter((x) => x.some(wanted)).filter(mine)) {
      await newChat();
      for (const s of c) await run(s, 'conversation');
    }
    expect(rows.slice(before).filter((r) => !r.ok).length).toBeLessThanOrEqual(1);
  }, LONG);

  // How good the replies are is for a person to judge; these only count.
  it.each([
    ['lookup', LOOKUPS],
    ['everyday', EVERYDAY],
    ['messy', MESSY],
  ] as const)('everyday use: %s', async (group, conversations) => {
    const before = rows.length;
    for (const c of conversations.filter((x) => x.some(wanted)).filter(mine)) {
      await newChat();
      phone.web.page = undefined;
      for (const s of c) await run(s, group);
    }
    phone.web.page = undefined;
    const part = rows.slice(before);
    expect(part.filter((r) => !r.ok).length).toBeLessThanOrEqual(part.length / 4);
  }, LONG);

  it.skipIf(fresh)('keeps conversations apart', async () => {
    await assistant.openChat([
      { role: 'user', content: 'The secret word is plumtree.' },
      { role: 'assistant', content: "Got it, I'll keep that in mind." },
    ]);
    const first = await assistant.ask('What was the secret word?', { onText: () => {} });
    await newChat();
    const second = await assistant.ask('What was the secret word?', { onText: () => {} });
    console.log(`same chat: “${first.text}”\nnew chat:  “${second.text}”`);
    expect(first.text).toMatch(/plum/i);
    expect(second.text).not.toMatch(/plum/i);
  }, 300_000);

  it.skipIf(!vision)('sees a picture, then goes on with the chat', async () => {
    await newChat();
    const t = Date.now();
    const seen = await assistant.look('What shapes and colours are these?', PICTURE, { onText: () => {} });
    const after = await assistant.ask('Which of them was red?', { onText: () => {} });
    console.log(`picture, ${Date.now() - t} ms: “${seen.text}” then “${after.text}”`);
    expect(seen.text).toMatch(/red/i);
    expect(seen.text).toMatch(/blue/i);
    expect(after.text).toMatch(/circle/i);
  }, 300_000);

  it('stops at once and carries on afterwards', async () => {
    await newChat();
    let words = 0;
    const t = Date.now();
    let asked = 0;
    const reply = await assistant.ask('Write a long story about a lighthouse keeper.', {
      onText: () => {
        if (++words === 5) {
          asked = Date.now();
          assistant.stop();
        }
      },
    });
    console.log(`stopped ${Date.now() - asked} ms after asking, ${asked - t} ms in: “${reply.text}”`);
    expect(reply.stopped).toBe(true);
    await run({ say: 'What is the capital of Japan?', does: {}, reply: /tokyo/i }, 'after stop');
  }, 300_000);
});
