// The one assistant the app has, and when its model is in memory.
//
// On Android the model stays loaded while the app is off screen, under a
// foreground service (keepAlive.ts), so coming back is instant. After half an
// hour away it is let go; it loads again on return.
import * as FileSystem from 'expo-file-system/legacy';
import { AppState } from 'react-native';

import { toTurns } from '@/src/chat/rows';
import * as ChatStore from '@/src/chat/store';
import type { ModelSpec } from '@/src/models/catalog';
import * as ModelManager from '@/src/models/ModelManager';
import * as Settings from '@/src/settings/store';

import { Assistant, type Hooks, type Preferences, type Reply } from './assistant';
import { device } from './device';
import {
  armKeepAlive,
  clearBackgroundTimer,
  holdWakeLock,
  isGuarding,
  setBackgroundTimer,
  stopKeepAlive,
} from './keepAlive';
import { native } from './native';
import type { LoadInfo } from './native.types';
import * as Trace from './trace';

export const assistant = new Assistant(native, device);

// ---------------------------------------------------------------------------
// The loaded model

export type EngineStatus =
  | { id: string; phase: 'loading' }
  | { id: string; phase: 'ready'; info: LoadInfo }
  | { id: string; phase: 'failed'; error: string };

let status: EngineStatus | null = null;
const listeners = new Set<() => void>();
const setStatus = (s: EngineStatus | null) => {
  status = s;
  listeners.forEach((l) => l());
};
export const getStatus = (): EngineStatus | null => status;
export const subscribe = (l: () => void): (() => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

function preferences(): Preferences {
  const s = Settings.get();
  return { style: { temperature: s.temperature, maxTokens: s.maxTokens }, extra: s.personaExtra };
}

/** Have this model in memory. Does nothing when it already is, or is on its way. */
export async function ensureLoaded(spec: ModelSpec): Promise<void> {
  if (status?.id === spec.id && status.phase !== 'failed') return;
  // A download that finishes off screen. Nothing protects the memory it would
  // take there; installLifecycle() loads it on return.
  if (AppState.currentState === 'background') return;
  const mine: EngineStatus = { id: spec.id, phase: 'loading' };
  setStatus(mine);
  const from = Date.now();
  try {
    const info = await assistant.load(
      { modelPath: ModelManager.filePath(spec), contextTokens: spec.contextTokens, drafter: true, vision: true },
      Settings.init().then(preferences),
    );
    if (status !== mine) return; // another model was asked for meanwhile
    Trace.loaded(spec.name, info, Date.now() - from);
    setStatus({ id: spec.id, phase: 'ready', info });
  } catch (e) {
    if (status === mine) setStatus({ id: spec.id, phase: 'failed', error: e instanceof Error ? e.message : String(e) });
  }
}

/**
 * Bring the assistant into the conversation on the chat screen. Done ahead of
 * the next message, so that message does not have to wait for it.
 */
export function openStoredChat(): void {
  void assistant.openChat(toTurns(ChatStore.getCurrentMessages())).catch(() => {});
}

/** Free the memory. */
export async function release(): Promise<void> {
  setStatus(null);
  await assistant.unload();
}

// ---------------------------------------------------------------------------
// Turns

async function turn(message: string, work: () => Promise<Reply>): Promise<Reply> {
  // A reply that outlives the screen going dark must not be put to sleep.
  holdWakeLock(true);
  const at = Date.now();
  try {
    const reply = await work();
    Trace.turn(message, reply, Date.now() - at);
    return reply;
  } catch (e) {
    Trace.failed(message, e);
    throw e;
  } finally {
    if (!assistant.isBusy) holdWakeLock(false);
  }
}

export const ask = (message: string, hooks: Hooks): Promise<Reply> =>
  turn(message, () => assistant.ask(message, hooks));

export const look = (question: string, imageUri: string, hooks: Pick<Hooks, 'onText'>): Promise<Reply> =>
  turn(question, () => assistant.look(question, decodeURIComponent(imageUri.replace(/^file:\/\//, '')), hooks));

// ---------------------------------------------------------------------------
// App lifecycle

/** How long the model stays in memory while the app is off screen. */
const RESIDENT_MS = 30 * 60_000;
const RELEASE_TIMER = 'engine-release';
/** Settings are typed into; wait for a pause before acting on them. */
const SETTLE_MS = 1000;

const loadActive = () => {
  const active = ModelManager.getActive();
  if (active) void ensureLoaded(active);
};
const away = () => AppState.currentState !== 'active';
let installed = false;

/** Install once, from the root layout. */
export function installLifecycle(): void {
  if (installed) return;
  installed = true;
  armKeepAlive('Whisper', 'Ready when you return.');

  AppState.addEventListener('change', (state) => {
    if (state === 'active') {
      clearBackgroundTimer(RELEASE_TIMER);
      loadActive();
      // Midnight may have passed.
      void assistant.refresh().catch(() => {});
    } else if (state === 'background') {
      if (!status) return stopKeepAlive(); // nothing to look after
      if (!isGuarding()) return;
      setBackgroundTimer(RELEASE_TIMER, RESIDENT_MS, () => {
        if (!away()) return;
        void assistant.unload(away).then((gone) => {
          if (!gone) return;
          setStatus(null);
          stopKeepAlive();
          if (!away()) loadActive(); // back while it was going
        });
      });
    }
  });

  let timer: ReturnType<typeof setTimeout> | undefined;
  let applied = JSON.stringify(preferences());
  Settings.subscribe(() => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      const wanted = JSON.stringify(preferences());
      if (wanted === applied) return;
      applied = wanted;
      void assistant.refresh(preferences()).catch(() => {});
    }, SETTLE_MS);
  });

  // Conversation snapshots written by versions with the previous engine.
  const cache = FileSystem.cacheDirectory ?? FileSystem.documentDirectory;
  for (const f of ['llama-session.bin', 'llama-session.json', 'llama-session-system.txt']) {
    void FileSystem.deleteAsync(cache + f, { idempotent: true }).catch(() => {});
  }
}
