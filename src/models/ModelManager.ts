// Model manager: owns everything about model files on disk — download with
// progress, cancel, delete, the active-model selection, and user-added custom
// models. Persists its state to a small JSON file; screens subscribe for
// changes via useSyncExternalStore.
import * as FileSystem from 'expo-file-system/legacy';
import { Platform } from 'react-native';
import { z } from 'zod';

import { CATALOG, formatBytes, type ModelSpec } from './catalog';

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
  // Model ids with an interrupted/paused download whose .part files should be
  // kept and resumed rather than deleted on startup.
  paused: z.array(z.string()).catch([]),
});

const MODELS_DIR = FileSystem.documentDirectory + 'models/';
/** What the engine keeps per model to start faster; about 1 GB for Gemma 4 E2B. The system may clear it. */
const ENGINE_CACHE_DIR = FileSystem.cacheDirectory + 'engine/';
const ENGINE_CACHE_BYTES = 1024 ** 3;
const HEADROOM_BYTES = 300 * 1024 ** 2;
const STATE_PATH = FileSystem.documentDirectory + 'model-manager.json';

export type ModelStatus = {
  installed: boolean;
  downloading: boolean;
  /** An interrupted download with .part bytes on disk, resumable. */
  paused: boolean;
  progress: number; // 0..1 while downloading/paused
  bytesWritten: number;
  bytesTotal: number; // 0 when unknown (custom models)
  /** Smoothed transfer rate while downloading, bytes/second (0 = not yet known). */
  bytesPerSec?: number;
  /** Set while waiting to retry after a dropped connection: the attempt number. */
  retrying?: number;
};

type PersistedState = {
  activeId: string | null;
  custom: ModelSpec[];
  paused: string[];
};

let state: PersistedState = {
  activeId: null,
  custom: [],
  paused: [],
};
const statuses = new Map<string, ModelStatus>();
const inFlight = new Map<string, FileSystem.DownloadResumable>();

// --- download run tracking ---
// A download is one long async function waiting on a native promise. Pause and
// Cancel used to work only by poking that native call and then WAITING for the
// function to notice and tidy up — so whenever the promise settled late, or
// never, or the tap landed in a gap where no native call was registered yet,
// the row stayed on "downloading" with two buttons that did nothing, until the
// app was force-closed.
//
// Now each download() call is a numbered RUN, and Pause/Cancel settle the
// visible state THEMSELVES, immediately: they bump the number (which detaches
// the old run — it sees it is stale at its next step and returns without
// touching anything) and then write the new status. The UI never again waits
// on the native layer to become responsive.
const runs = new Map<string, number>();
/** Ids with a live (not detached) download run. The source of truth for
 *  `status.downloading` whenever statuses are recomputed from disk. */
const running = new Set<string>();

/** Detach whatever run is in flight for `id` and return its native handle. */
function detachRun(id: string): FileSystem.DownloadResumable | undefined {
  runs.set(id, (runs.get(id) ?? 0) + 1);
  speed.delete(id);
  running.delete(id);
  const resumable = inFlight.get(id);
  inFlight.delete(id);
  return resumable;
}

/** Longest Pause/Cancel waits for the native layer before moving on. */
const NATIVE_STOP_TIMEOUT_MS = 4000;

function settleWithin(work: Promise<unknown>, ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    const done = () => {
      clearTimeout(timer);
      resolve();
    };
    work.then(done, done);
  });
}

async function sizeOf(path: string): Promise<number> {
  const i = await FileSystem.getInfoAsync(path);
  return i.exists ? (i.size ?? 0) : 0;
}

const partBytes = (spec: ModelSpec): Promise<number> => sizeOf(MODELS_DIR + spec.filename + '.part');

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

/** Idempotent. Loads persisted state, cleans up abandoned partial files. */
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

    // .part files belonging to a paused/interrupted download are KEPT — they
    // resume from the byte they stopped at instead of restarting a multi-GB
    // download from zero.
    const resumable = new Set<string>();
    for (const id of state.paused) {
      const spec = getModel(id);
      if (spec) resumable.add(spec.filename + '.part');
    }
    const entries = await FileSystem.readDirectoryAsync(MODELS_DIR).catch(() => []);
    for (const f of entries) {
      if (f.endsWith('.part') && !resumable.has(f)) {
        await FileSystem.deleteAsync(MODELS_DIR + f, { idempotent: true });
      }
    }

    await refreshStatuses();
    emit();
  })();
  return initPromise;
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

export function getStatus(id: string): ModelStatus {
  return (
    statuses.get(id) ?? {
      installed: false,
      downloading: false,
      paused: false,
      progress: 0,
      bytesWritten: 0,
      bytesTotal: 0,
    }
  );
}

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
    const prev = getStatus(spec.id);
    if (!installed && state.paused.includes(spec.id) && !running.has(spec.id)) {
      // Interrupted download: report how far it got so Resume shows progress.
      const bytes = await partBytes(spec);
      statuses.set(spec.id, {
        installed: false,
        downloading: false,
        paused: true,
        progress: spec.sizeBytes > 0 ? Math.min(bytes / spec.sizeBytes, 0.99) : 0,
        bytesWritten: bytes,
        bytesTotal: spec.sizeBytes,
      });
      continue;
    }
    // `downloading` is recomputed, never carried over: a stale `true` here is
    // exactly the stuck row described above.
    statuses.set(spec.id, {
      ...prev,
      installed,
      paused: false,
      downloading: !installed && running.has(spec.id),
    });
  }
}

// --- actions ---
export function setActive(id: string | null): void {
  state.activeId = id;
  void persist();
  emit();
}

// Every model file starts with "LITERTLM". Catches an error page saved as a
// model, which would otherwise only surface as an opaque load error.
const MAGIC_B64 = 'TElURVJUTE0=';

async function validate(path: string, filename: string): Promise<void> {
  const head = await FileSystem.readAsStringAsync(path, {
    encoding: FileSystem.EncodingType.Base64,
    position: 0,
    length: 8,
  }).catch(() => null);
  if (head !== MAGIC_B64) {
    await FileSystem.deleteAsync(path, { idempotent: true });
    throw new PermanentDownloadError(
      `${filename} downloaded but isn't a valid model file (the server may have returned an error page). Please try again.`,
    );
  }
}

function setDownloading(
  id: string,
  progress: number,
  bytesWritten: number,
  bytesTotal: number,
  retrying?: number,
) {
  statuses.set(id, {
    installed: false,
    downloading: true,
    paused: false,
    progress,
    bytesWritten,
    bytesTotal,
    bytesPerSec: trackSpeed(id, bytesWritten),
    ...(retrying ? { retrying } : {}),
  });
}

// --- transfer rate, for "8.4 MB/s · 2 min left" ---
// Sampled at most every half second and smoothed, so the figure is readable
// rather than jittering with every progress event. Reset whenever a run starts
// or stops, so a resumed download never reports the bytes already on disk as
// having arrived in its first half second.
const speed = new Map<string, { t: number; bytes: number; bps: number }>();
function trackSpeed(id: string, bytes: number): number {
  const now = Date.now();
  const s = speed.get(id);
  if (!s || bytes < s.bytes) {
    speed.set(id, { t: now, bytes, bps: 0 });
    return 0;
  }
  const dt = (now - s.t) / 1000;
  if (dt < 0.5) return s.bps;
  const instant = (bytes - s.bytes) / dt;
  const bps = s.bps > 0 ? s.bps * 0.7 + instant * 0.3 : instant;
  speed.set(id, { t: now, bytes, bps });
  return bps;
}

/**
 * A failure retrying cannot fix: no space, an HTTP error status, or bytes that
 * are not a model. Anything else — a dropped connection, a transfer torn down
 * underneath us, a socket timeout — is retried automatically (RETRY_DELAYS_MS),
 * resuming from the bytes already on disk, before the row falls back to
 * "Paused · tap Resume".
 */
class PermanentDownloadError extends Error {}
const RETRY_DELAYS_MS = [2_000, 5_000, 15_000];
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// Progress events arrive many times a second; every emit() re-renders every
// subscribed screen. Coalesce to ~4 fps — plenty for a progress bar.
const lastProgressEmit = new Map<string, number>();
function emitProgress(id: string): void {
  const now = Date.now();
  if (now - (lastProgressEmit.get(id) ?? 0) < 250) return;
  lastProgressEmit.set(id, now);
  emit();
}

/**
 * Download `spec`. The file lands as `.part` and is renamed on success, so an
 * interrupted download never
 * masquerades as an installed model. Interrupted/paused downloads keep their
 * .part bytes and resume from that offset (HTTP Range) on Android.
 *
 * Resolves quietly when paused or cancelled. Rejects on a real failure — and
 * in that case the bytes already on disk are KEPT and the row is left paused,
 * so a dropped connection 150 MB into a multi-GB file costs a tap on Resume,
 * not the 150 MB.
 */
export async function download(spec: ModelSpec): Promise<void> {
  const status = getStatus(spec.id);
  if (status.downloading || status.installed) return;

  const run = (runs.get(spec.id) ?? 0) + 1;
  runs.set(spec.id, run);
  speed.delete(spec.id);
  running.add(spec.id);
  /** False once Pause/Cancel (or a newer run) has taken this download over. */
  const live = () => runs.get(spec.id) === run;

  const already = status.bytesWritten;
  // Shown immediately — before the storage check and the state write below —
  // so there is no window in which the row still offers "Download".
  setDownloading(spec.id, status.progress, already, spec.sizeBytes);
  emit();

  try {
    // Refuse a download that cannot fit. `sizeBytes` is 0 (unknown) for custom
    // models — those proceed unchecked.
    if (spec.sizeBytes > 0) {
      const free = await FileSystem.getFreeDiskStorageAsync().catch(() => null);
      const needed = spec.sizeBytes - already + ENGINE_CACHE_BYTES + HEADROOM_BYTES;
      if (free != null && free < needed) {
        throw new PermanentDownloadError(
          `Not enough storage: this model needs ${formatBytes(needed)} more, but only ${formatBytes(free)} is free. Delete another model or free up space first.`,
        );
      }
    }
    if (!live()) return;

    // Persist "download in flight" BEFORE starting so a killed app resumes
    // instead of restarting from zero.
    if (!state.paused.includes(spec.id)) {
      state.paused = [...state.paused, spec.id];
      await persist();
    }

    /** True when the file is on disk; undefined when Pause/Cancel took the run
     *  over. Throws on failure. */
    const fetchFile = async (): Promise<true | undefined> => {
      const finalPath = MODELS_DIR + spec.filename;
      const partPath = finalPath + '.part';
      if ((await FileSystem.getInfoAsync(finalPath)).exists) return true;

      // Resume from existing .part bytes. On Android, resumeData is the byte
      // offset sent as a Range header and the file is opened in append mode.
      // iOS resumeData is an opaque NSURLSession blob we can't synthesize, so
      // iOS restarts the file.
      let resumeFrom = await partBytes(spec);
      if (resumeFrom > 0 && Platform.OS !== 'android') {
        await FileSystem.deleteAsync(partPath, { idempotent: true });
        resumeFrom = 0;
      }
      if (!live()) return;

      const resumable = FileSystem.createDownloadResumable(
        spec.url,
        partPath,
        {},
        ({ totalBytesWritten, totalBytesExpectedToWrite }) => {
          if (!live()) return; // a late event from a run that was paused/cancelled
          setDownloading(
            spec.id,
            totalBytesExpectedToWrite > 0 ? totalBytesWritten / totalBytesExpectedToWrite : 0,
            totalBytesWritten,
            spec.sizeBytes > 0 ? spec.sizeBytes : totalBytesExpectedToWrite,
          );
          emitProgress(spec.id);
        },
        resumeFrom > 0 ? String(resumeFrom) : undefined,
      );
      inFlight.set(spec.id, resumable);

      const result = resumeFrom > 0 ? await resumable.resumeAsync() : await resumable.downloadAsync();
      if (!live()) return;
      inFlight.delete(spec.id);
      // No result without a pause/cancel of ours: the transfer was torn down
      // underneath us. Treated as an interruption, like any network failure.
      if (!result) throw new Error(`The download of ${spec.name} was interrupted.`);
      if (resumeFrom > 0 && result.status === 200) {
        // Server ignored the Range request and re-sent the whole file, which
        // got APPENDED to the partial — the .part is now corrupt. Scrap it.
        await FileSystem.deleteAsync(partPath, { idempotent: true });
        throw new Error(
          `The server restarted ${spec.name} from the beginning; the partial file was discarded. Please try again.`,
        );
      }
      if (result.status !== 200 && result.status !== 206) {
        // An error page, not model bytes: never keep it as a partial.
        await FileSystem.deleteAsync(partPath, { idempotent: true });
        throw new PermanentDownloadError(`Download failed for ${spec.name} (HTTP ${result.status}).`);
      }
      await validate(partPath, spec.name);
      await FileSystem.moveAsync({ from: partPath, to: finalPath });
      return live() ? true : undefined;
    };

    // A dropped connection is retried, resuming from the bytes on disk, before
    // the failure reaches the user. The row keeps showing progress meanwhile,
    // with "Connection dropped — retrying" in place of the speed.
    for (let attempt = 0; ; attempt++) {
      try {
        if (!(await fetchFile())) return;
        break;
      } catch (e) {
        if (!live() || e instanceof PermanentDownloadError || attempt >= RETRY_DELAYS_MS.length) {
          throw e;
        }
        const cur = getStatus(spec.id);
        setDownloading(spec.id, cur.progress, cur.bytesWritten, cur.bytesTotal, attempt + 1);
        emit();
        await sleep(RETRY_DELAYS_MS[attempt]!);
        if (!live()) return;
        speed.delete(spec.id);
      }
    }

    running.delete(spec.id);
    state.paused = state.paused.filter((id) => id !== spec.id);
    await persist();
    statuses.set(spec.id, {
      installed: true,
      downloading: false,
      paused: false,
      progress: 1,
      bytesWritten: spec.sizeBytes,
      bytesTotal: spec.sizeBytes,
    });
    // First successful download becomes the active model automatically.
    if (!state.activeId || !getActive()) setActive(spec.id);
    emit();
  } catch (e) {
    // Paused or cancelled while we were awaiting: that call already settled
    // the state, and whatever the native layer threw on its way down is noise.
    if (!live()) return;
    running.delete(spec.id);
    inFlight.delete(spec.id);
    // A real failure. Keep whatever bytes made it to disk and leave the row
    // paused so Resume continues from there; with nothing on disk there is
    // nothing to resume, so drop back to a plain "Download".
    if ((await partBytes(spec)) === 0) {
      state.paused = state.paused.filter((id) => id !== spec.id);
      await persist();
    }
    await refreshStatuses();
    emit();
    throw e;
  }
}

/** Stop the network transfer but keep the bytes — resumable via download(). */
export async function pauseDownload(id: string): Promise<void> {
  if (!getStatus(id).downloading) return;
  const resumable = detachRun(id);
  // The row leaves "downloading" NOW; the native teardown is awaited only so
  // the byte count shown is final, and only for a bounded time.
  statuses.set(id, { ...getStatus(id), downloading: false, paused: true });
  emit();
  if (resumable) {
    await settleWithin(
      resumable.pauseAsync().catch(() => resumable.cancelAsync().catch(() => {})),
      NATIVE_STOP_TIMEOUT_MS,
    );
  }
  if (!state.paused.includes(id)) {
    state.paused = [...state.paused, id];
    await persist();
  }
  await refreshStatuses();
  emit();
}

/** Abandon a download entirely, deleting any partial bytes. */
export async function cancelDownload(id: string): Promise<void> {
  const resumable = detachRun(id);
  const idle: ModelStatus = {
    installed: false,
    downloading: false,
    paused: false,
    progress: 0,
    bytesWritten: 0,
    bytesTotal: 0,
  };
  statuses.set(id, idle);
  emit();
  if (resumable) {
    await settleWithin(resumable.cancelAsync().catch(() => {}), NATIVE_STOP_TIMEOUT_MS);
  }
  state.paused = state.paused.filter((p) => p !== id);
  await persist();
  const spec = getModel(id);
  if (spec) {
    await FileSystem.deleteAsync(MODELS_DIR + spec.filename + '.part', { idempotent: true });
  }
  statuses.set(id, idle);
  await refreshStatuses();
  emit();
}

/** Delete a model. Clears the active selection if it pointed here. */
export async function remove(spec: ModelSpec): Promise<void> {
  await FileSystem.deleteAsync(MODELS_DIR + spec.filename, { idempotent: true });
  for (const f of await FileSystem.readDirectoryAsync(ENGINE_CACHE_DIR).catch(() => [])) {
    if (f.startsWith(spec.filename)) await FileSystem.deleteAsync(ENGINE_CACHE_DIR + f, { idempotent: true });
  }
  statuses.set(spec.id, {
    installed: false,
    downloading: false,
    paused: false,
    progress: 0,
    bytesWritten: 0,
    bytesTotal: 0,
  });
  if (state.activeId === spec.id) state.activeId = null;
  if (spec.custom) state.custom = state.custom.filter((m) => m.id !== spec.id);
  await persist();
  emit();
}

/** Add a model by its download link: another build of Gemma 4, for example a fine-tuned one. */
export function addCustom(input: { name: string; url: string }): ModelSpec {
  const url = input.url.trim();
  const path = url.split('?')[0] ?? '';
  if (!/^https?:\/\//.test(url) || !/\.litertlm$/i.test(path)) {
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
  statuses.set(id, {
    installed: false,
    downloading: false,
    paused: false,
    progress: 0,
    bytesWritten: 0,
    bytesTotal: 0,
  });
  void persist();
  emit();
  return spec;
}
