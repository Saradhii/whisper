// Push-to-talk recording for the chat composer's dictation button: collects
// mic frames between startRecording() and stopRecording() and hands back one
// 16 kHz mono Int16 buffer for whisper. Built on mic.ts, the single owner of
// the microphone (shared with live mode), so the two can never fight over the
// native recorder.
import { createMicMonitor, type MicHealth, type MicMonitor } from './micHealth';
import { openMic, MIC_SAMPLE_RATE, type MicError, type MicSession } from './mic';
import { concatPcm, durationMs, frameLevel, levelToUnit } from './pcm';

let session: MicSession | null = null;
let chunks: Int16Array[] = [];
let level = 0; // 0..1, most recent frame, for the waveform
let monitor: MicMonitor | null = null;
let lastError: MicError | null = null;
let starting: Promise<void> | null = null;

/** Begin recording. No-op if already recording. Rejects if the mic can't be
 *  opened — callers must surface that instead of recording silence. */
export function startRecording(): Promise<void> {
  if (session) return Promise.resolve();
  if (starting) return starting;
  starting = doStart().finally(() => {
    starting = null;
  });
  return starting;
}

async function doStart(): Promise<void> {
  chunks = [];
  level = 0;
  lastError = null;
  monitor = createMicMonitor(Date.now());
  const m = monitor;
  session = await openMic({
    onFrame: (pcm) => {
      const { db, maxAbs } = frameLevel(pcm);
      m.frame(Date.now(), durationMs(pcm.length, MIC_SAMPLE_RATE), maxAbs);
      level = levelToUnit(db);
      chunks.push(pcm);
    },
    onError: (e) => {
      lastError = e;
      session = null;
    },
    onSilenced: (s) => m.nativeSilenced(s),
  }).catch((e: unknown) => {
    monitor = null;
    throw e;
  });
}

/** Current mic level (0..1), sampled by the waveform on an interval. */
export function currentAmplitude(): number {
  return session ? level : 0;
}

export type RecordingResult = {
  /** Mono Int16 PCM at 16 kHz, or null if nothing was captured. */
  pcm: Int16Array | null;
  /** What the mic did during the recording, for an honest error message. */
  health: MicHealth;
  error: MicError | null;
};

/** Stop recording and return what was captured plus the mic's health. */
export function stopRecordingDetailed(): RecordingResult {
  const health = monitor?.assess(Date.now()) ?? 'no-frames';
  const error = lastError;
  session?.stop();
  session = null;
  monitor = null;
  const pcm = chunks.length ? concatPcm(chunks) : null;
  chunks = [];
  level = 0;
  return { pcm: pcm && pcm.length ? pcm : null, health, error };
}

/** Stop recording and return the captured audio (null if none). */
export function stopRecording(): Int16Array | null {
  return stopRecordingDetailed().pcm;
}
