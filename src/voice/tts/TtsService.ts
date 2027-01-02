// On-device text-to-speech via sherpa-onnx + Kokoro-82M. The Kokoro model is
// downloaded once through the library's model registry (like our LLM/whisper
// downloads), the engine is created lazily, and generated PCM is written to a
// WAV and played through expo-audio. Voice = Kokoro speaker id (sid).
import { createAudioPlayer, setAudioModeAsync, type AudioPlayer } from 'expo-audio';
import * as FileSystem from 'expo-file-system/legacy';
import {
  ensureModelByCategory,
  getLocalModelPathByCategory,
  isModelDownloadedByCategory,
  ModelCategory,
  refreshModelsByCategory,
  subscribeDownloadProgress,
  type TtsModelMeta,
} from 'react-native-sherpa-onnx/download';
import { createTTS, saveAudioToFile, type TtsEngine } from 'react-native-sherpa-onnx/tts';

import { splitThinking } from '@/src/chat/thinking';

import { giveBack } from '../giveBack';
import { whenIdle } from '../idle';
import { takeSentences } from './sentences';

let modelId: string | null = null;
let engine: TtsEngine | null = null;
let engineLoading: Promise<TtsEngine> | null = null;
let player: AudioPlayer | null = null;
let playerWavPath: string | null = null; // deleted when its playback is stopped
let seq = 0; // cancels stale playback when a newer utterance starts
let clipSeq = 0; // unique suffix for streamed clips so their wavs never collide
let activeStream: { cancel: () => void } | null = null; // live streaming session
// The synthesis in flight, so unload never destroys the engine under it.
let synthesizing: Promise<unknown> = Promise.resolve();
// Bumped by every engine request; an unload that started before a newer
// request must not destroy the engine that request is about to use.
let wanted = 0;

/** How long the voice stays loaded after a reply was read out. Live mode keeps it until it ends. */
const IDLE_MS = 3 * 60_000;
const idle = whenIdle('voice-release', IDLE_MS, () => {
  if (!activeStream) void unload();
});
let speaking = 0; // replies being read out by speak(), up to the start of playback

function synth(eng: TtsEngine, text: string, sid: number) {
  const p = eng.generateSpeech(text, { sid });
  synthesizing = p.catch(() => {});
  return p;
}

export type TtsDownloadProgress = { progress: number }; // 0..1

/**
 * Resolve the Kokoro TTS model id from the library's registry. Must use
 * refreshModelsByCategory (which fetches + caches from the sherpa-onnx GitHub
 * release) — listModelsByCategory only reads the cache and is empty on first run.
 */
async function kokoroId(): Promise<string> {
  if (modelId) return modelId;
  let models: TtsModelMeta[] = [];
  try {
    models = (await refreshModelsByCategory(ModelCategory.Tts)) as TtsModelMeta[];
  } catch {
    throw new Error("Couldn't reach the voice catalog. Check your connection and try again.");
  }
  const kokoros = models.filter((m) => m.type === 'kokoro');
  if (!kokoros.length) {
    throw new Error("Couldn't reach the voice catalog. Check your connection and try again.");
  }
  // Prefer the int8 multi-lang v1.0 build (~86 MB) whose voice order matches
  // our voice list; then any int8 Kokoro; then any Kokoro.
  const pick =
    kokoros.find((m) => m.id.includes('int8') && m.id.includes('multi-lang-v1_0')) ??
    kokoros.find((m) => m.id.includes('int8')) ??
    kokoros[0]!;
  modelId = pick.id;
  return pick.id;
}

export async function isDownloaded(): Promise<boolean> {
  return isModelDownloadedByCategory(ModelCategory.Tts, await kokoroId());
}

/** Download the Kokoro model (once), reporting progress. */
export async function ensureModel(onProgress?: (p: TtsDownloadProgress) => void): Promise<void> {
  const id = await kokoroId();
  if (await isModelDownloadedByCategory(ModelCategory.Tts, id)) return;
  const unsub = onProgress
    ? subscribeDownloadProgress((_category, mId, progress) => {
        if (mId === id) onProgress({ progress: progress.percent / 100 });
      })
    : undefined;
  try {
    await ensureModelByCategory(ModelCategory.Tts, id);
  } finally {
    unsub?.();
  }
}

async function getEngine(): Promise<TtsEngine> {
  wanted++;
  idle.busy();
  if (engine) return engine;
  if (engineLoading) return engineLoading;
  engineLoading = (async () => {
    const id = await kokoroId();
    await ensureModel();
    const path = await getLocalModelPathByCategory(ModelCategory.Tts, id);
    if (!path) throw new Error('Kokoro model files are missing.');
    engine = await createTTS({ modelPath: { type: 'file', path }, modelType: 'kokoro' });
    return engine;
  })();
  engineLoading.catch(() => {
    engineLoading = null;
  });
  return engineLoading;
}

/** Download (if needed) and load the voice engine ahead of the first reply,
 *  so live mode's first answer does not stall on an 80 MB download or model
 *  load while the user waits in silence. */
export async function warmUp(onProgress?: (p: TtsDownloadProgress) => void): Promise<void> {
  if (!engine) await ensureModel(onProgress);
  await getEngine();
}

// Strip markdown / reasoning so the spoken text is clean prose.
function speakable(text: string): string {
  return splitThinking(text)
    .answer.replace(/```[\s\S]*?```/g, ' code block ')
    .replace(/[*_#`>~|]/g, '')
    // Bounded classes rather than `.*?`: lazy dots retry from every '[' in the
    // reply, which is quadratic on a model that degenerates into brackets, and
    // they also match ACROSS a ']' into the next link. '[' is excluded from the
    // link text as well as ']' — without that, a run of '[' still costs a full
    // scan per opener. Linear, and more correct.
    .replace(/\[([^\][]*)\]\([^)]*\)/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Synthesize `text` with the given voice and play it. Cancels any prior audio.
 * Resolves with the playback duration in seconds (0 if nothing was spoken), so
 * callers (e.g. live mode) can wait for speech to finish before continuing.
 */
export async function speak(text: string, sid: number): Promise<number> {
  const clean = speakable(text);
  if (!clean) return 0;
  activeStream?.cancel(); // a one-shot supersedes any live stream
  activeStream = null;
  const mine = ++seq;
  let seconds = 0;
  speaking++;
  try {
    const eng = await getEngine();
    if (mine !== seq) return 0; // superseded while the engine loaded
    const audio = await synth(eng, clean, sid);
    if (mine !== seq) return 0; // superseded while synthesizing
    const wavPath = `${FileSystem.cacheDirectory}tts-${mine}.wav`;
    await saveAudioToFile(audio, wavPath.replace('file://', ''));
    await setAudioModeAsync({ playsInSilentMode: true, interruptionMode: 'doNotMix' }).catch(() => {});
    if (mine !== seq) return 0;
    stopPlayer(); // stop the previous utterance's audio, keep our seq ownership
    player = createAudioPlayer(wavPath);
    playerWavPath = wavPath;
    player.play();
    const rate = audio.sampleRate > 0 ? audio.sampleRate : 24000;
    seconds = audio.samples.length / rate;
    return seconds;
  } finally {
    // Also when it was stopped half way; not while something newer uses the voice.
    if (--speaking === 0 && !activeStream) idle.done(seconds * 1000);
  }
}

// Play one wav to completion. Resolves on the real playback-finished event, or
// a duration-based fallback if the event never fires. `onEnd` is exposed so a
// cancel can cut playback short and settle the promise immediately.
function playToEnd(
  wavPath: string,
  durationS: number,
  register: (cancel: () => void) => void,
): Promise<void> {
  return new Promise<void>((resolve) => {
    let settled = false;
    const p = createAudioPlayer(wavPath);
    let sub: { remove: () => void } | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const cleanup = () => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      try {
        sub?.remove();
      } catch {
        // listener already gone
      }
      try {
        p.remove();
      } catch {
        // player already released
      }
      void FileSystem.deleteAsync(wavPath, { idempotent: true }).catch(() => {});
      resolve();
    };
    register(cleanup); // let the queue abort this clip on cancel
    sub = p.addListener('playbackStatusUpdate', (s: { didJustFinish?: boolean }) => {
      if (s?.didJustFinish) cleanup();
    });
    // Fallback so a missed finish event never hangs the live loop.
    timer = setTimeout(cleanup, durationS * 1000 + 400);
    p.play();
  });
}

export type SpeechStream = {
  /** Feed streamed reply text; complete sentences are spoken as they form. */
  push: (delta: string) => void;
  /** No more text — resolves once everything queued has finished playing. */
  end: () => Promise<void>;
  /** Abort synthesis and playback immediately. */
  cancel: () => void;
};

/**
 * Stream speech sentence-by-sentence: the first sentence starts playing while
 * the model is still generating the rest, cutting time-to-first-audio in live
 * mode from "whole reply" down to "first sentence". Only one stream (or one-shot
 * speak) is active at a time.
 */
export function speakStream(sid: number, onError?: (e: unknown) => void): SpeechStream {
  activeStream?.cancel();
  const mine = ++seq;
  stopPlayer();
  const owns = () => mine === seq;

  let buffer = '';
  const queue: string[] = [];
  let ended = false;
  let working = false;
  let cancelled = false;
  let drained: (() => void) | null = null;
  let cancelClip: (() => void) | null = null;

  const finishIfDrained = () => {
    if (!working && queue.length === 0 && (ended || cancelled) && drained) {
      const done = drained;
      drained = null;
      done();
    }
  };

  async function work(): Promise<void> {
    if (working) return;
    working = true;
    try {
      while (queue.length && owns() && !cancelled) {
        const clean = speakable(queue.shift()!);
        if (!clean) continue;
        const eng = await getEngine();
        if (!owns() || cancelled) break;
        const audio = await synth(eng, clean, sid);
        if (!owns() || cancelled) break;
        const wavPath = `${FileSystem.cacheDirectory}tts-${mine}-${clipSeq++}.wav`;
        await saveAudioToFile(audio, wavPath.replace('file://', ''));
        await setAudioModeAsync({ playsInSilentMode: true, interruptionMode: 'doNotMix' }).catch(() => {});
        if (!owns() || cancelled) {
          void FileSystem.deleteAsync(wavPath, { idempotent: true }).catch(() => {});
          break;
        }
        const rate = audio.sampleRate > 0 ? audio.sampleRate : 24000;
        await playToEnd(wavPath, audio.samples.length / rate, (c) => (cancelClip = c));
        cancelClip = null;
      }
    } catch (e) {
      // A synthesis/playback failure used to escape as an unhandled
      // rejection and leave the queue non-empty, so end() never resolved and
      // live mode hung in "Speaking". Drop the rest and report it.
      queue.length = 0;
      cancelClip = null;
      onError?.(e);
    } finally {
      working = false;
      finishIfDrained();
    }
  }

  const stream: SpeechStream = {
    push(delta: string) {
      if (cancelled || !owns()) return;
      buffer += delta;
      const { done, rest } = takeSentences(buffer);
      buffer = rest;
      if (done.length) {
        queue.push(...done);
        void work();
      }
    },
    end() {
      return new Promise<void>((resolve) => {
        if (!cancelled && owns() && buffer.trim()) {
          queue.push(buffer);
          buffer = '';
          void work();
        }
        ended = true;
        drained = resolve;
        finishIfDrained();
      });
    },
    cancel() {
      cancelled = true;
      cancelClip?.();
      cancelClip = null;
      queue.length = 0;
      if (activeStream === stream) activeStream = null;
      finishIfDrained();
    },
  };
  activeStream = stream;
  return stream;
}

/** Release the current audio player without cancelling in-flight synthesis. */
function stopPlayer(): void {
  if (player) {
    try {
      player.remove();
    } catch {
      // player already released
    }
    player = null;
  }
  // Every utterance writes its own WAV; without this they accumulate in the
  // cache directory forever (one per spoken reply).
  if (playerWavPath) {
    void FileSystem.deleteAsync(playerWavPath, { idempotent: true }).catch(() => {});
    playerWavPath = null;
  }
}

/** Stop any current playback and cancel in-flight synthesis (one-shot or stream). */
export function stop(): void {
  seq++;
  activeStream?.cancel();
  activeStream = null;
  stopPlayer();
}

/** Free the engine: at the end of live mode, or when it has not been used for a while. */
export async function unload(): Promise<void> {
  idle.busy();
  stop();
  const want = wanted;
  if (engineLoading) await engineLoading.catch(() => {});
  await synthesizing;
  if (want !== wanted) return; // the engine was asked for again meanwhile
  const e = engine;
  engine = null;
  engineLoading = null;
  if (!e) return;
  await e.destroy().catch(() => {});
  await giveBack();
}
