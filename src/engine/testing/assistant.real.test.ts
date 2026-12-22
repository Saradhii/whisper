// The shipping assistant against the shipping model, on this computer.
//
//   cd modules/whisper-engine/host && gradle installDist
//   WHISPER_MODEL=/path/to/gemma-4-E2B-it.litertlm npm run test:model
//
// Needs JDK 25 on JAVA_HOME. Every reply is printed: read them, because a
// passing check says the right thing happened, not that it was said well.
import path from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { Assistant } from '../assistant';
import type { ToolName } from '../tools';
import { fakePhone } from './fakePhone';
import { missing, startHost } from './host';
import { CONVERSATIONS, NOW, SCENARIOS, UNSEEN, type Scenario } from './scenarios';

const PICTURE = path.join(__dirname, 'shapes.jpg');

const why = missing();
if (why) console.log(`Skipping the real model: ${why}`);

const median = (v: number[]) => [...v].sort((a, b) => a - b)[Math.floor(v.length / 2)] ?? 0;

describe.skipIf(why)('the real model', () => {
  const native = why ? null! : startHost();
  const phone = fakePhone(() => NOW);
  const assistant = new Assistant(native, phone.device, () => NOW);
  const rows: { group: string; ok: boolean; seen: number; total: number }[] = [];
  // The same answer every time, unless WHISPER_TEMPERATURE asks for the app's own (0.7).
  const temperature = Number(process.env.WHISPER_TEMPERATURE ?? 0);
  // WHISPER_ONLY=alarm,torch runs just the requests that contain a word.
  const only = process.env.WHISPER_ONLY?.split(',').map((w) => w.trim().toLowerCase());
  const wanted = (s: Scenario) => !only || only.some((w) => s.say.toLowerCase().includes(w));

  beforeAll(async () => {
    const modelPath = process.env.WHISPER_MODEL!;
    const t = Date.now();
    const info = await assistant.load(
      { modelPath, cacheDir: process.env.WHISPER_CACHE ?? '/tmp/whisper-model-cache', backend: 'cpu', vision: true, contextTokens: Number(process.env.WHISPER_CONTEXT ?? 4096) },
      { style: temperature ? { temperature, maxTokens: 1024 } : { temperature: 0, topK: 1, maxTokens: 512 } },
    );
    console.log(`loaded on ${info.backend}: weights ${info.ms} ms, ready ${Date.now() - t} ms`);
  }, 300_000);

  afterAll(async () => {
    const line = (group: string) => {
      const r = rows.filter((x) => x.group === group);
      const right = r.filter((x) => x.ok).length;
      return `${group.padEnd(12)} ${right}/${r.length} right · first response ${median(r.map((x) => x.seen))} ms · done ${median(r.map((x) => x.total))} ms (medians)`;
    };
    console.log(['', ...[...new Set(rows.map((r) => r.group))].map(line)].join('\n'));
    await assistant.unload().catch(() => {});
    native.kill();
  });

  async function run(s: Scenario, group: string): Promise<void> {
    phone.done.length = 0;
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
      ...(s.reply && !s.reply.test(reply.text) ? [`reply should match ${s.reply}`] : []),
      ...(/<\||\|>|tool_call|<think/.test(reply.text) ? ['markers in the reply'] : []),
    ];
    rows.push({ group, ok: !problems.length, seen, total });
    const did_ = phone.done.map((d) => `${d.name}${JSON.stringify(d.input)}`).join(' ');
    console.log(
      `${problems.length ? 'BAD' : 'ok '} ${String(seen).padStart(5)} ${String(total).padStart(5)} ms  ${s.say}\n` +
        `      ${did_ ? `[${did_}] ` : ''}→ ${reply.text.replace(/\n/g, ' ⏎ ')}${problems.length ? `\n      !! ${problems.join('; ')}` : ''}`,
    );
  }

  it('handles one-off requests', async () => {
    for (const s of SCENARIOS.filter(wanted)) {
      await assistant.openChat([]);
      await run(s, Object.keys(s.does ?? {}).length ? 'phone' : 'chat');
    }
    const wrong = rows.filter((r) => !r.ok).length;
    expect(wrong).toBeLessThanOrEqual(3);
  }, 900_000);

  it('handles requests the instructions were not chosen for', async () => {
    const before = rows.length;
    for (const s of UNSEEN.filter(wanted)) {
      await assistant.openChat([]);
      await run(s, 'unseen');
    }
    expect(rows.slice(before).filter((r) => !r.ok).length).toBeLessThanOrEqual(UNSEEN.length / 4);
  }, 900_000);

  it('keeps track of a conversation', async () => {
    const before = rows.length;
    for (const c of CONVERSATIONS.filter((x) => x.some(wanted))) {
      await assistant.openChat([]);
      for (const s of c) await run(s, 'conversation');
    }
    expect(rows.slice(before).filter((r) => !r.ok).length).toBeLessThanOrEqual(1);
  }, 600_000);

  it('keeps conversations apart', async () => {
    await assistant.openChat([
      { role: 'user', content: 'The secret word is plumtree.' },
      { role: 'assistant', content: "Got it, I'll keep that in mind." },
    ]);
    const first = await assistant.ask('What was the secret word?', { onText: () => {} });
    await assistant.openChat([]);
    const second = await assistant.ask('What was the secret word?', { onText: () => {} });
    console.log(`same chat: “${first.text}”\nnew chat:  “${second.text}”`);
    expect(first.text).toMatch(/plum/i);
    expect(second.text).not.toMatch(/plum/i);
  }, 120_000);

  it('sees a picture, then goes on with the chat', async () => {
    await assistant.openChat([]);
    const t = Date.now();
    const seen = await assistant.look('What shapes and colours are these?', PICTURE, { onText: () => {} });
    const after = await assistant.ask('Which of them was red?', { onText: () => {} });
    console.log(`picture, ${Date.now() - t} ms: “${seen.text}” then “${after.text}”`);
    expect(seen.text).toMatch(/red/i);
    expect(seen.text).toMatch(/blue/i);
    expect(after.text).toMatch(/circle/i);
  }, 120_000);

  it('stops at once and carries on afterwards', async () => {
    await assistant.openChat([]);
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
  }, 120_000);
});
