// A model made of prepared answers, for testing the loop without one.
import type { NativeEngine, StepStats } from '../native.types';

export type Script = (input: string, onText: (s: string) => void) => string | Promise<string>;

export function fakeModel() {
  const log: { op: string; text: string }[] = [];
  const replies: (string | Script | Error)[] = [];
  let position = 0;
  let stopped = false;
  const tokens = (s: string) => Math.ceil(s.length / 4);
  const stats = (input: string, output = ''): StepStats => ({
    position,
    inputTokens: tokens(input),
    inputMs: 1,
    firstTextMs: 1,
    outputTokens: tokens(output),
    totalMs: 2,
    stopped,
  });
  const native: NativeEngine = {
    async load(o) {
      log.push({ op: 'load', text: o.modelPath });
      return { backend: 'cpu', ms: 1, gpuError: null };
    },
    async setPreface(text) {
      log.push({ op: 'preface', text });
      position = tokens(text);
      return stats(text);
    },
    async open(text) {
      log.push({ op: 'open', text });
      stopped = false;
      position = 1200 + tokens(text);
      return stats(text);
    },
    async append(text) {
      log.push({ op: 'append', text });
      position += tokens(text);
      return stats(text);
    },
    async generate(text, onText) {
      log.push({ op: 'generate', text });
      const next = replies.shift();
      if (next === undefined) throw new Error('The fake model has nothing left to say.');
      if (next instanceof Error) throw next;
      const out = typeof next === 'string' ? next : await next(text, onText);
      if (typeof next === 'string') for (const w of next.match(/\S+\s*|\s+/g) ?? []) onText(w);
      position += tokens(text) + tokens(out);
      return stats(text, out);
    },
    async describe(_s, _q, _i, onText) {
      onText('A cat on a sofa.');
      return stats('', 'A cat on a sofa.');
    },
    stop() {
      log.push({ op: 'stop', text: '' });
      stopped = true;
    },
    async unload() {
      log.push({ op: 'unload', text: '' });
    },
  };
  return {
    native,
    log,
    /** What the model says next, in order. */
    says: (...r: (string | Script | Error)[]) => void replies.push(...r),
    ops: () => log.map((l) => l.op).join(' '),
    clear: () => void log.splice(0),
  };
}

/** A tool call as Gemma writes it. */
export const call = (name: string, args: Record<string, string | number | boolean> = {}): string =>
  `<|tool_call>call:${name}{${Object.entries(args)
    .map(([k, v]) => `${k}:${typeof v === 'string' ? `<|"|>${v}<|"|>` : v}`)
    .join(',')}}<tool_call|>`;
