// Binding to the native engine (modules/whisper-engine, Android).
import { requireOptionalNativeModule } from 'expo-modules-core';

import type { LoadInfo, LoadOptions, NativeEngine, StepStats, Style } from './native.types';

/** Streaming calls also return everything that was written. */
type Written = StepStats & { text: string };

type Module = {
  load(o: LoadOptions): Promise<LoadInfo>;
  setPreface(text: string, style: Style): Promise<StepStats>;
  open(text: string): Promise<StepStats>;
  append(text: string): Promise<StepStats>;
  generate(id: number, text: string): Promise<Written>;
  describe(id: number, system: string, question: string, image: string): Promise<Written>;
  stop(): void;
  unload(): Promise<void>;
  addListener(event: 'onText', listener: (e: { id: number; text: string }) => void): { remove(): void };
};

const module = requireOptionalNativeModule<Module>('WhisperEngine');

const need = (): Module => {
  if (!module) throw new Error('Whisper can only run models on Android for now.');
  return module;
};

let seq = 0;

/** Run a streaming call, passing on only the text that belongs to it. */
async function streaming(
  start: (m: Module, id: number) => Promise<Written>,
  onText: (s: string) => void,
): Promise<StepStats> {
  const m = need();
  const id = ++seq;
  let seen = 0;
  const sub = m.addListener('onText', (e) => {
    if (e.id !== id) return;
    seen += e.text.length;
    onText(e.text);
  });
  try {
    const { text, ...stats } = await start(m, id);
    // Events and results travel separately. Whatever has not arrived is here.
    if (text.length > seen) onText(text.slice(seen));
    return stats;
  } finally {
    sub.remove();
  }
}

/** Whether this build can run a model at all. */
export const hasEngine = module !== null;

export const native: NativeEngine = {
  load: async (o) => need().load(o),
  setPreface: async (text, style) => need().setPreface(text, style),
  open: async (text) => need().open(text),
  append: async (text) => need().append(text),
  generate: (text, onText) => streaming((m, id) => m.generate(id, text), onText),
  describe: (system, question, image, onText) =>
    streaming((m, id) => m.describe(id, system, question, image), onText),
  stop: () => module?.stop(),
  unload: async () => module?.unload(),
};
