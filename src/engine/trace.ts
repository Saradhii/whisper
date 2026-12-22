// What the last turns did and what each step cost. In memory only: it is gone
// when the app closes, and is never written anywhere.
import type { Reply, TraceStep } from './assistant';
import type { LoadInfo } from './native.types';

export type TraceEntry = {
  id: number;
  at: number;
  title: string;
  /** Milliseconds until something was shown, and until the turn was over. */
  firstMs?: number;
  totalMs?: number;
  error?: string;
  detail?: string;
  steps: TraceStep[];
};

const KEEP = 40;
let entries: TraceEntry[] = [];
let seq = 0;
const listeners = new Set<() => void>();

export const list = (): TraceEntry[] => entries;
export const subscribe = (l: () => void): (() => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

function add(e: Omit<TraceEntry, 'id' | 'at'>): void {
  entries = [{ id: ++seq, at: Date.now(), ...e }, ...entries].slice(0, KEEP);
  listeners.forEach((l) => l());
}

export function clear(): void {
  entries = [];
  listeners.forEach((l) => l());
}

/** One line per step, for the system log: timings, never what was said. */
export function summary(reply: Reply, totalMs: number): string {
  const steps = reply.steps.map((s) =>
    s.kind === 'tool'
      ? `${s.name} ${s.ms}ms`
      : `model in=${s.stats.inputTokens}/${s.stats.inputMs}ms first=${s.stats.firstTextMs}ms out=${s.stats.outputTokens}/${s.stats.totalMs}ms`,
  );
  return `[engine] turn ${totalMs}ms${reply.stopped ? ' stopped' : ''}: ${steps.join(' | ')}`;
}

/** `readyMs` includes reading the instructions, which is most of it on a CPU. */
export function loaded(model: string, info: LoadInfo, readyMs: number): void {
  console.log(`[engine] ready on ${info.backend} in ${readyMs}ms, model ${info.ms}ms${info.gpuError ? ` (GPU: ${info.gpuError})` : ''}`);
  add({
    title: `Loaded ${model} on the ${info.backend.toUpperCase()}`,
    totalMs: readyMs,
    ...(info.gpuError ? { detail: `The GPU was not used: ${info.gpuError}` } : {}),
    steps: [],
  });
}

export function turn(message: string, reply: Reply, totalMs: number): void {
  console.log(summary(reply, totalMs));
  const first = reply.steps[0];
  add({
    title: message,
    totalMs,
    ...(first?.kind === 'model' && first.stats.firstTextMs >= 0 ? { firstMs: first.stats.firstTextMs } : {}),
    steps: reply.steps,
  });
}

export function failed(message: string, e: unknown): void {
  const error = e instanceof Error ? e.message : String(e);
  console.log(`[engine] turn failed: ${error}`);
  add({ title: message, error, steps: [] });
}
