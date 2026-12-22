// The models Whisper can run. All of them speak the prompt format in
// src/engine/format.ts, which is written for the Gemma 4 family.
export type ModelSpec = {
  id: string;
  name: string;
  description: string;
  url: string;
  /** Name under the models/ directory. */
  filename: string;
  /** 0 when unknown (added by the user). */
  sizeBytes: number;
  /** Less memory than this and the phone is likely to close the app. 0 when unknown. */
  minRamBytes: number;
  /** Context window, in tokens. */
  contextTokens: number;
  suggested?: boolean;
  custom?: boolean;
};

export const GB = 1024 ** 3;

export const CATALOG: ModelSpec[] = [
  {
    id: 'gemma-4-e2b',
    name: 'Gemma 4 E2B',
    description:
      'The best fit for most phones. Fast answers, phone actions like alarms, calendar and web search, and it can look at pictures.',
    url: 'https://huggingface.co/litert-community/gemma-4-E2B-it-litert-lm/resolve/main/gemma-4-E2B-it.litertlm',
    filename: 'gemma-4-e2b.litertlm',
    sizeBytes: 2_481_831_936,
    minRamBytes: 6 * GB,
    contextTokens: 4096,
    suggested: true,
  },
  {
    id: 'gemma-4-e4b',
    name: 'Gemma 4 E4B',
    description: 'The bigger version: better answers, about half the speed. For phones with plenty of memory.',
    url: 'https://huggingface.co/litert-community/gemma-4-E4B-it-litert-lm/resolve/main/gemma-4-E4B-it.litertlm',
    filename: 'gemma-4-e4b.litertlm',
    sizeBytes: 3_486_040_064,
    minRamBytes: 12 * GB,
    contextTokens: 4096,
  },
];

export function formatBytes(bytes: number): string {
  if (bytes <= 0) return '?';
  if (bytes >= GB) return `${(bytes / GB).toFixed(1)} GB`;
  return `${Math.round(bytes / 1024 ** 2)} MB`;
}

/** Phones report a little less memory than is on the box, so allow for that. */
export const isShortOfMemory = (spec: ModelSpec, deviceRamBytes: number | null): boolean =>
  !!deviceRamBytes && deviceRamBytes < spec.minRamBytes * 0.85;
