// The one owner of the microphone. Wraps @fugood/react-native-audio-pcm-stream
// (a streaming AudioRecord module: init → start → 'data' events → stop) so that
// exactly one consumer holds it at a time, and so that its failure modes reach
// the consumer instead of looking like a quiet room.
//
// Live mode opens it ONCE per session and keeps it streaming; it decides what
// to do with frames itself (it ignores them while the assistant speaks).
// Dictation (recorder.ts) opens it per recording. Opening while another
// consumer holds it preempts that consumer (it gets onError 'preempted').
//
// Events are subscribed on DeviceEventEmitter directly rather than through the
// library's AudioRecord.on(), which calls removeAllListeners('data') on the
// global emitter every time and wraps a native module with no addListener /
// removeListeners (RN warns, then routes through the same DeviceEventEmitter
// anyway). The extra 'RNLiveAudioStreamError' / 'RNLiveAudioStreamStatus'
// events come from patches/@fugood+react-native-audio-pcm-stream+1.1.4.patch.
import AudioRecord from '@fugood/react-native-audio-pcm-stream';
import { DeviceEventEmitter, type EmitterSubscription } from 'react-native';

import { decodePcm16Base64 } from './pcm';

export const MIC_SAMPLE_RATE = 16000;

/** Android MediaRecorder.AudioSource values. */
export const MicSource = {
  /** Tuned for ASR: no AGC/noise suppression by spec, so quiet but clean. */
  VOICE_RECOGNITION: 6,
  /** The plain mic; usually has AGC, so louder. Used as a fallback. */
  MIC: 1,
} as const;

export type MicErrorCode =
  | 'init_failed' // AudioRecord could not be created (mic busy, bad params)
  | 'start_failed' // startRecording() did not enter RECORDING
  | 'read_failed' // read() returned an error (audio server died, device lost)
  | 'exception' // the reader thread threw
  | 'preempted'; // another consumer opened the mic

export type MicError = { code: MicErrorCode; message: string };

export type MicHandlers = {
  onFrame: (pcm: Int16Array) => void;
  onError?: (e: MicError) => void;
  /** Android reported the capture as silenced (true) or live (false). */
  onSilenced?: (silenced: boolean) => void;
};

export type MicSession = {
  readonly source: number;
  /** Stop and release the mic. Idempotent. */
  stop: () => void;
  isActive: () => boolean;
};

type Owner = {
  id: number;
  handlers: MicHandlers;
  subs: EmitterSubscription[];
};

let owner: Owner | null = null;
let nextId = 1;

function parseNativeError(raw: unknown): MicError {
  const s = typeof raw === 'string' ? raw : String(raw);
  const code = s.split(':')[0];
  if (code === 'start_failed') {
    return { code, message: 'The microphone would not start recording.' };
  }
  if (code === 'read_failed') {
    return { code, message: `The microphone stopped delivering audio (${s}).` };
  }
  return { code: 'exception', message: `Microphone error: ${s}` };
}

function release(o: Owner, nativeStop: boolean): void {
  for (const s of o.subs) s.remove();
  o.subs = [];
  if (owner === o) owner = null;
  if (nativeStop) {
    try {
      AudioRecord.stop();
    } catch {
      // module already stopped
    }
  }
}

/**
 * Open the mic and start streaming 16 kHz mono PCM frames to `handlers`.
 * Rejects (with a MicError-shaped Error) if the recorder cannot be created.
 * A failure after that point arrives through `onError`.
 */
export async function openMic(
  handlers: MicHandlers,
  opts: { source?: number; bufferMs?: number } = {},
): Promise<MicSession> {
  const source = opts.source ?? MicSource.VOICE_RECOGNITION;
  const prev = owner;
  if (prev) {
    release(prev, true);
    prev.handlers.onError?.({ code: 'preempted', message: 'Another screen took the microphone.' });
  }

  const me: Owner = { id: nextId++, handlers, subs: [] };
  owner = me;
  const mine = () => owner === me;

  // Subscribe before start() so the first chunk is never missed. Handlers
  // check ownership so a late event from a previous session is dropped.
  me.subs.push(
    DeviceEventEmitter.addListener('data', (b64: unknown) => {
      if (!mine() || typeof b64 !== 'string') return;
      const pcm = decodePcm16Base64(b64);
      if (pcm.length) handlers.onFrame(pcm);
    }),
    DeviceEventEmitter.addListener('RNLiveAudioStreamError', (raw: unknown) => {
      if (!mine()) return;
      const err = parseNativeError(raw);
      // The native session is over; drop our side too, but let the consumer
      // decide whether to reopen.
      release(me, false);
      handlers.onError?.(err);
    }),
    DeviceEventEmitter.addListener('RNLiveAudioStreamStatus', (status: unknown) => {
      if (!mine()) return;
      handlers.onSilenced?.(status === 'silenced');
    }),
  );

  // ~100 ms chunks: plenty for endpointing, and a tenth of the bridge traffic
  // of the module's default (getMinBufferSize, often 20-40 ms).
  const bufferBytes = Math.round((MIC_SAMPLE_RATE * (opts.bufferMs ?? 100)) / 1000) * 2;
  try {
    // init() is a Promise method: it resolves once the AudioRecord exists and
    // is STATE_INITIALIZED (it also tears down any previous native session
    // first, joining its reader thread). Native methods run in call order on
    // one thread, so start() below cannot overtake it.
    await AudioRecord.init({
      sampleRate: MIC_SAMPLE_RATE,
      channels: 1,
      bitsPerSample: 16,
      audioSource: source,
      bufferSize: bufferBytes,
      wavFile: '', // unused by this streaming module
    });
  } catch (e) {
    if (mine()) release(me, false);
    const detail = e instanceof Error ? e.message : String(e);
    const err = new Error(`The microphone could not be opened (${detail}).`);
    (err as Error & { code?: MicErrorCode }).code = 'init_failed';
    throw err;
  }
  if (!mine()) {
    // Stopped (or preempted) while init was in flight: do not start. If
    // nobody else holds the mic, release the recorder init just created; if
    // a newer consumer does, its own init() replaces it (a stop() here would
    // kill that consumer's session instead).
    if (owner === null) {
      try {
        AudioRecord.stop();
      } catch {
        // nothing running
      }
    }
    throw new Error('Microphone open was cancelled.');
  }
  AudioRecord.start();

  return {
    source,
    stop: () => {
      if (mine()) release(me, true);
    },
    isActive: mine,
  };
}

/** Whether any consumer currently holds the mic. */
export function micBusy(): boolean {
  return owner !== null;
}
