// The surface of the native engine (modules/whisper-engine). Kept apart from
// the binding so the assistant can be driven by the desktop host in tests.

export type LoadOptions = {
  modelPath: string;
  /** Where the compiled model is kept. The app has its own place for it. */
  cacheDir?: string;
  backend?: 'auto' | 'gpu' | 'cpu';
  threads?: number;
  contextTokens?: number;
  /** The file carries a draft model that speeds up replies. */
  drafter?: boolean;
  vision?: boolean;
  /** False for models with a running state (Qwen3.5, LFM). See TextEngine.kt. */
  copies?: boolean;
};

/** How replies are written. */
export type Style = { temperature?: number; topK?: number; topP?: number; maxTokens?: number };

export type LoadInfo = { backend: 'gpu' | 'cpu'; ms: number; gpuError?: string | null };

export type StepStats = {
  /** Tokens of the context now in use. */
  position: number;
  inputTokens: number;
  inputMs: number;
  /** From the call to the first text, or -1 when there was none. */
  firstTextMs: number;
  outputTokens: number;
  totalMs: number;
  stopped: boolean;
};

export type NativeEngine = {
  load(o: LoadOptions): Promise<LoadInfo>;
  setPreface(text: string, style: Style): Promise<StepStats>;
  open(text: string): Promise<StepStats>;
  append(text: string): Promise<StepStats>;
  generate(text: string, onText: (s: string) => void): Promise<StepStats>;
  describe(system: string, question: string, imagePath: string, onText: (s: string) => void): Promise<StepStats>;
  stop(): void;
  unload(): Promise<unknown>;
};
