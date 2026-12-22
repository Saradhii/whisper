// Model manager: owns everything about model files on disk — what is there, what
// is on its way (the native downloader does the work), delete, the active-model
// selection, and user-added custom models. Persists its state to a small JSON
// file; screens subscribe for changes via useSyncExternalStore.
import * as FileSystem from 'expo-file-system/legacy';
import { AppState } from 'react-native';
import { z } from 'zod';

import { CATALOG, formatBytes, type ModelSpec } from './catalog';
import { native, type DownloadNews } from './downloads';

// Boundary schema for the persisted state file: a hand-edited or corrupted
// file, or one from an older app version, degrades gracefully instead of
// crashing startup. Models added to a version with another engine do not match
// and are dropped; their files show up in oldFiles().
const ModelSpecSchema = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string(),
  url: z.string(),
  filename: z.string().endsWith('.litertlm'),
  sizeBytes: z.number(),
  minRamBytes: z.number(),
  contextTokens: z.number(),
  custom: z.boolean().optional(),
});

const PersistedSchema = z.object({
  activeId: z.string().nullable().catch(null),
  custom: z
    .array(z.unknown())
    .catch([])
    .transform((list) => list.flatMap((m) => (ModelSpecSchema.safeParse(m).success ? [m as ModelSpec] : []))),
});

const MODELS_DIR = FileSystem.documentDirectory + 'models/';
/** What the engine keeps per model to start faster; about 1 GB for Gemma 4 E2B. The system may clear it. */
const ENGINE_CACHE_DIR = FileSystem.cacheDirectory + 'engine/';
const ENGINE_CACHE_BYTES = 1024 ** 3;
const HEADROOM_BYTES = 300 * 1024 ** 2;
const STATE_PATH = FileSystem.documentDirectory + 'model-manager.json';

export type ModelStatus = {
  installed: boolean;
  /** On its way: running, or waiting to go on by itself. */
  downloading: boolean;
  /** Part of it is on disk, and nothing happens until it is resumed. */
  paused: boolean;
  progress: number; // 0..1 while downloading/paused
  bytesWritten: number;
  bytesTotal: number; // 0 when unknown (custom models)
  /** What a download in progress is doing. */
  phase?: 'starting' | 'running' | 'reconnecting' | 'waiting' | 'checking';
  /** While downloading, bytes/second (0 = not yet known). */
  bytesPerSec?: number;
  /** May use mobile data. */
  mobile?: boolean;
  /** Why it was given up. */
  error?: string;
};

const IDLE: ModelStatus = {
  installed: false,
  downloading: false,
  paused: false,
  progress: 0,
  bytesWritten: 0,
  bytesTotal: 0,
};

type PersistedState = {
  activeId: string | null;
  custom: ModelSpec[];
};

let state: PersistedState = {
  activeId: null,
  custom: [],
};
const statuses = new Map<string, ModelStatus>();
/** Asked for, but not yet known to the downloader. */
const starting = new Set<string>();

async function sizeOf(path: string): Promise<number> {
  const i = await FileSystem.getInfoAsync(path);
  return i.exists ? (i.size ?? 0) : 0;
}

// --- change notification (useSyncExternalStore contract) ---
let version = 0;
const listeners = new Set<() => void>();

function emit(): void {
  version++;
  listeners.forEach((l) => l());
}

export function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getVersion(): number {
  return version;
}

// --- init & persistence ---
let initPromise: Promise<void> | null = null;

/** Idempotent. Loads the state, goes on with downloads and removes files that belong to nothing. */
export function init(): Promise<void> {
  if (initPromise) return initPromise;
  initPromise = (async () => {
    await FileSystem.makeDirectoryAsync(MODELS_DIR, { intermediates: true }).catch(() => {});

    const raw = await FileSystem.readAsStringAsync(STATE_PATH).catch(() => null);
    if (raw) {
      try {
        const parsed = PersistedSchema.safeParse(JSON.parse(raw));
        if (parsed.success) state = parsed.data;
      } catch {
        // corrupt state file — start fresh
      }
    }

    // What has arrived of a model is kept, however the download ended. (Next to
    // the .part file is a .part.map, which says what of it is there.)
    const known = allModels().map((m) => m.filename + '.part');
    const entries = await FileSystem.readDirectoryAsync(MODELS_DIR).catch(() => []);
    for (const f of entries) {
      if (/\.part(?:\.map)?$/.test(f) && !known.includes(f.replace(/\.map$/, ''))) {
        await FileSystem.deleteAsync(MODELS_DIR + f, { idempotent: true });
      }
    }

    native?.addListener('onChange', (news) => {
      hear(news);
      emit();
    });
    await catchUp();
    // Android may have ended a download meanwhile, or the network changed unseen.
    AppState.addEventListener('change', (s) => {
      if (s === 'active') void catchUp();
    });
  })();
  return initPromise;
}

/** Compare with what the downloader and the disk say, and go on with what was interrupted. */
async function catchUp(): Promise<void> {
  native?.resume();
  await refreshStatuses();
  // One may have finished while the app was closed.
  if (!getActive()) {
    const ready = allModels().find((m) => getStatus(m.id).installed);
    if (ready) setActive(ready.id);
  }
  emit();
}

async function persist(): Promise<void> {
  await FileSystem.writeAsStringAsync(STATE_PATH, JSON.stringify(state));
}

// --- queries ---
export function allModels(): ModelSpec[] {
  return [...CATALOG, ...state.custom];
}

export function getModel(id: string): ModelSpec | undefined {
  return allModels().find((m) => m.id === id);
}

export const getStatus = (id: string): ModelStatus => statuses.get(id) ?? IDLE;

export function getActive(): ModelSpec | null {
  if (!state.activeId) return null;
  const spec = getModel(state.activeId);
  return spec && getStatus(spec.id).installed ? spec : null;
}

/** Where the model is on disk, without the file:// prefix. */
export const filePath = (spec: ModelSpec): string => (MODELS_DIR + spec.filename).replace('file://', '');

/** What versions with the previous engine left behind: models, and the test recordings some people made. */
export async function oldFiles(): Promise<{ models: number; bytes: number }> {
  const paths = await oldPaths();
  const sizes = await Promise.all(paths.map(sizeOf));
  return { models: paths.filter((p) => p.endsWith('.gguf')).length, bytes: sizes.reduce((a, b) => a + b, 0) };
}

export async function removeOldFiles(): Promise<void> {
  for (const p of await oldPaths()) await FileSystem.deleteAsync(p, { idempotent: true });
  emit();
}

async function oldPaths(): Promise<string[]> {
  const names = await FileSystem.readDirectoryAsync(MODELS_DIR).catch(() => []);
  const recordings = FileSystem.documentDirectory + 'eval/';
  const { exists } = await FileSystem.getInfoAsync(recordings).catch(() => ({ exists: false }));
  return [...names.filter((f) => /\.gguf$/i.test(f)).map((f) => MODELS_DIR + f), ...(exists ? [recordings] : [])];
}

async function refreshStatuses(): Promise<void> {
  for (const spec of allModels()) {
    const installed = (await FileSystem.getInfoAsync(MODELS_DIR + spec.filename)).exists;
    const bytes = installed || !native ? 0 : await native.bytesOnDisk(filePath(spec));
    if (starting.has(spec.id)) continue;
    // Asked for last: it may have changed during the waits above.
    const news = native?.list().find((n) => n.id === spec.id);
    if (news && !installed) hear(news);
    else statuses.set(spec.id, installed ? { ...IDLE, installed } : stopped(bytes, spec.sizeBytes));
  }
}

const share = (bytes: number, total: number) => (total > 0 ? Math.min(bytes / total, 1) : 0);

/** Not on its way. With something on disk it can be resumed. */
const stopped = (bytes: number, total: number, error?: string): ModelStatus => ({
  ...IDLE,
  ...(bytes > 0 ? { paused: true, bytesWritten: bytes, bytesTotal: total, progress: share(bytes, total) } : {}),
  ...(error ? { error } : {}),
});

/** The downloader has something to say. */
function hear({ id, state: now, bytes, total, speed, mobile, error }: DownloadNews): void {
  if (!getModel(id)) return;
  switch (now) {
    case 'done':
      statuses.set(id, { ...IDLE, installed: true });
      // First successful download becomes the active model automatically.
      if (!getActive()) setActive(id);
      break;
    case 'gone':
      statuses.set(id, IDLE);
      break;
    case 'paused':
    case 'failed':
      statuses.set(id, stopped(bytes, total, error ?? undefined));
      break;
    default:
      statuses.set(id, {
        ...IDLE,
        downloading: true,
        progress: share(bytes, total),
        bytesWritten: bytes,
        bytesTotal: total,
        phase: now,
        bytesPerSec: speed,
        mobile,
      });
  }
}

// --- actions ---
export function setActive(id: string | null): void {
  state.activeId = id;
  void persist();
  emit();
}

/** What the phone is connected to: nothing, something free, or something that may cost money. */
export const connection = (): 'none' | 'free' | 'metered' => native?.connection() ?? 'none';

/**
 * Start or resume the download of `spec`. It then goes on by itself, whatever
 * happens to the app, and shows up in the status. Without `mobile` it waits for
 * a connection that is free. Rejects when it cannot start.
 */
export async function download(spec: ModelSpec, { mobile = false } = {}): Promise<void> {
  const before = getStatus(spec.id);
  if (before.installed || (before.downloading && before.mobile === mobile)) return;
  // At once, so that there is no moment in which it can be tapped again.
  starting.add(spec.id);
  statuses.set(spec.id, { ...before, downloading: true, paused: false, phase: 'starting', mobile, error: undefined });
  emit();
  try {
    if (!native) throw new Error('Models can only be downloaded on Android.');
    // 0 (unknown) for custom models — those proceed unchecked.
    if (spec.sizeBytes > 0) {
      const free = await FileSystem.getFreeDiskStorageAsync().catch(() => null);
      const needed = spec.sizeBytes - before.bytesWritten + ENGINE_CACHE_BYTES + HEADROOM_BYTES;
      if (free != null && free < needed) {
        throw new Error(
          `Not enough storage: this model needs ${formatBytes(needed)} more, but only ${formatBytes(free)} is free. Delete another model or free up space first.`,
        );
      }
    }
    if (!starting.has(spec.id)) return; // paused or cancelled meanwhile
    native.start({
      id: spec.id,
      url: spec.url,
      path: filePath(spec),
      title: spec.name,
      size: spec.sizeBytes,
      mobile,
    });
  } catch (e) {
    statuses.set(spec.id, before);
    emit();
    throw e;
  } finally {
    starting.delete(spec.id);
  }
}

/** Keeps what has arrived — download() goes on from there. */
export function pauseDownload(id: string): void {
  const s = getStatus(id);
  if (!s.downloading) return;
  starting.delete(id);
  statuses.set(id, stopped(s.bytesWritten, s.bytesTotal));
  native?.pause(id);
  emit();
}

/** Abandon a download entirely, deleting what has arrived. */
export async function cancelDownload(id: string): Promise<void> {
  starting.delete(id);
  statuses.set(id, IDLE);
  emit();
  const spec = getModel(id);
  if (spec) await native?.cancel(id, filePath(spec));
}

/** Delete a model. Clears the active selection if it pointed here. */
export async function remove(spec: ModelSpec): Promise<void> {
  await FileSystem.deleteAsync(MODELS_DIR + spec.filename, { idempotent: true });
  for (const f of await FileSystem.readDirectoryAsync(ENGINE_CACHE_DIR).catch(() => [])) {
    if (f.startsWith(spec.filename)) await FileSystem.deleteAsync(ENGINE_CACHE_DIR + f, { idempotent: true });
  }
  statuses.set(spec.id, IDLE);
  if (state.activeId === spec.id) state.activeId = null;
  if (spec.custom) state.custom = state.custom.filter((m) => m.id !== spec.id);
  await persist();
  emit();
}

/** Add a model by its download link: another build of Gemma 4, for example a fine-tuned one. */
export function addCustom(input: { name: string; url: string }): ModelSpec {
  const url = input.url.trim();
  const path = url.split('?')[0] ?? '';
  if (!/^https:\/\//.test(url) || !/\.litertlm$/i.test(path)) {
    throw new Error('The link has to go straight to a .litertlm file.');
  }
  if (!/gemma-?4/i.test(path)) {
    throw new Error('Only models from the Gemma 4 family work with Whisper.');
  }
  const file = decodeURIComponent(path.split('/').pop()!).replace(/[^\w.-]+/g, '-');
  const id = `custom-${Date.now().toString(36)}`;
  const spec: ModelSpec = {
    id,
    name: input.name.trim() || file.replace(/\.litertlm$/i, ''),
    description: 'Added by you.',
    url,
    filename: `${id}-${file.replace(/\.litertlm$/i, '')}.litertlm`,
    sizeBytes: 0,
    minRamBytes: 0,
    contextTokens: 4096,
    custom: true,
  };

  state.custom = [...state.custom, spec];
  void persist();
  emit();
  return spec;
}
