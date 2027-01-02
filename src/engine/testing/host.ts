// The native engine, on a desktop: the app's own Kotlin core running in a JVM
// (modules/whisper-engine/host), spoken to over stdin and stdout. Lets the
// tests run the shipping TypeScript against the shipping model without a phone.
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline';

import type { NativeEngine } from '../native.types';

const HOST = path.resolve(
  __dirname,
  '../../../modules/whisper-engine/host/build/install/whisper-engine-host/bin/whisper-engine-host',
);

/** Why the real model cannot run here, or null when it can. */
export function missing(): string | null {
  if (!existsSync(HOST)) return 'build the host first: cd modules/whisper-engine/host && gradle installDist';
  if (!process.env.WHISPER_MODEL) return 'set WHISPER_MODEL to a .litertlm file';
  if (!existsSync(process.env.WHISPER_MODEL)) return `no such file: ${process.env.WHISPER_MODEL}`;
  return null;
}

type Pending = { resolve: (v: never) => void; reject: (e: Error) => void; onText?: (s: string) => void };

/** Memory of the host in MB: at most so far, and now without the model file's own pages. Linux only. */
export type Memory = { peak: number; own: number };

export function startHost(): NativeEngine & { kill(): void; memory(): Memory | null } {
  const child: ChildProcess = spawn(HOST, { stdio: ['pipe', 'pipe', 'ignore'], env: process.env });
  const pending = new Map<number, Pending>();
  let seq = 0;
  createInterface({ input: child.stdout! }).on('line', (line) => {
    const m = JSON.parse(line) as { id: number; text?: string; ok?: never; error?: string };
    const p = pending.get(m.id);
    if (!p) return;
    if (m.text !== undefined) return p.onText?.(m.text);
    pending.delete(m.id);
    if (m.error !== undefined) p.reject(new Error(m.error));
    else p.resolve(m.ok!);
  });
  child.on('exit', (code) => {
    for (const p of pending.values()) p.reject(new Error(`The engine host exited (${code}).`));
    pending.clear();
  });
  const call = <T>(op: string, args: object = {}, onText?: (s: string) => void): Promise<T> =>
    new Promise((resolve, reject) => {
      const id = ++seq;
      pending.set(id, { resolve, reject, onText } as Pending);
      child.stdin!.write(JSON.stringify({ id, op, ...args }) + '\n');
    });
  return {
    load: (o) => call('load', o),
    setPreface: (text, style) => call('setPreface', { text, ...style }),
    open: (text) => call('open', { text }),
    append: (text) => call('append', { text }),
    generate: (text, onText) => call('generate', { text }, onText),
    describe: (system, question, image, onText) => call('describe', { system, question, image }, onText),
    stop: () => void child.stdin!.write(JSON.stringify({ id: 0, op: 'stop' }) + '\n'),
    unload: () => call('unload'),
    kill: () => void child.kill(),
    memory: () => {
      const file = `/proc/${child.pid}/status`;
      if (!existsSync(file)) return null;
      const status = readFileSync(file, 'utf8');
      const mb = (key: string) => Math.round(Number(new RegExp(`${key}:\\s+(\\d+)`).exec(status)?.[1] ?? 0) / 1024);
      return { peak: mb('VmHWM'), own: mb('RssAnon') };
    },
  };
}
