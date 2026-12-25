// Live voice mode: a hands-free, half-duplex spoken conversation, entirely on
// device. One LiveSession owns everything a conversation needs:
//
//   mic (mic.ts, opened once and kept streaming through listening,
//        transcribing and thinking; released only while a reply plays)
//     → endpointer (endpointer.ts: when did the user start / stop talking)
//     → whisper (SpeechService.transcribe)
//     → the assistant (the same one as in chat, told to keep it short)
//     → TTS, sentence by sentence while the reply streams
//     → back to listening.
//
// Half-duplex: while the assistant transcribes or thinks, mic frames are
// dropped (still counted, so mic health stays visible); while it speaks the
// mic is released; listening re-arms a moment after playback ends so the tail
// of its own voice is not taken for the user. Tapping the flower interrupts a reply (or ends the user's
// turn early); the screen's End button disposes the session.
//
// The screen (app/live.tsx) renders `LiveState` and nothing else; all timing,
// cancellation and recovery lives here.
import { getRecordingPermissionsAsync, requestRecordingPermissionsAsync } from 'expo-audio';
import { AppState, type NativeEventSubscription } from 'react-native';

import * as Engine from '@/src/engine/runtime';
import * as ModelManager from '@/src/models/ModelManager';

import { createBackgroundGate, type BackgroundGate } from './backgroundGate';
import { createEndpointer, type EndpointEvent, type Endpointer } from './endpointer';
import { openMic, MicSource, MIC_SAMPLE_RATE, type MicError, type MicSession } from './mic';
import { createMicMonitor, type MicHealth, type MicMonitor } from './micHealth';
import { durationMs, frameLevel, levelToUnit, SILENCE_DB } from './pcm';
import * as SpeechService from './SpeechService';
import * as Tts from './tts/TtsService';
import * as TtsSettings from './tts/TtsStore';
import { askAloud, isYes } from './yes';

export type LivePhase =
  | 'preparing'
  | 'listening'
  | 'hearing' // the user is talking
  | 'transcribing'
  | 'thinking'
  | 'speaking'
  | 'paused' // app in the background
  | 'error';

export type LiveProblem =
  | { kind: 'no-model'; message: string }
  | { kind: 'permission'; message: string }
  | { kind: 'mic'; message: string }
  | { kind: 'failed'; message: string };

export type LiveDiag = {
  source: string;
  health: MicHealth | 'closed';
  frames: number;
  fps: number;
  levelDb: number;
  floorDb: number;
  peakDb: number;
  onDb: number;
};

export type LiveState = {
  phase: LivePhase;
  /** Progress line while preparing ("Downloading speech model… 40%"). */
  status: string | null;
  /** What the user said last turn. */
  heard: string;
  /** What the assistant is saying / said. */
  reply: string;
  /** A soft, recoverable note ("I didn't catch that"). */
  hint: string | null;
  /** A blocking problem; the screen offers a fix for it. */
  problem: LiveProblem | null;
  /** Spoken replies available (false: replies are shown as text only). */
  voice: boolean;
  diag: LiveDiag;
};

/** Ignore the mic this long after playback ends (speaker tail / room echo). */
const ECHO_TAIL_MS = 350;
/** Mic health / diagnostics cadence. */
const TICK_MS = 250;
/** After this long listening with nothing that crossed the speech bar, say so. */
const QUIET_HINT_MS = 9000;
/** Caption repaint interval while a reply streams. */
const CAPTION_MS = 50;

/** Sources to try, in order. VOICE_RECOGNITION is the one built for ASR; the
 *  plain MIC is the fallback when a device delivers nothing (or zeros) on it. */
const SOURCES: { id: number; label: string }[] = [
  { id: MicSource.VOICE_RECOGNITION, label: 'voice recognition' },
  { id: MicSource.MIC, label: 'microphone' },
];

const HINT_NO_WORDS = "I heard something but couldn't make out words — say it again?";
const HINT_QUIET = "I can't hear you well — try speaking a little closer to the phone.";

const MIC_MESSAGES: Record<'no-frames' | 'silenced' | 'stalled', string> = {
  'no-frames': "The microphone isn't sending any audio.",
  silenced:
    'Android is muting the microphone for Whisper. Check the microphone privacy ' +
    'toggle in quick settings, or whether another app is recording.',
  stalled: 'The microphone stopped sending audio.',
};

const INITIAL_DIAG: LiveDiag = {
  source: SOURCES[0]!.label,
  health: 'closed',
  frames: 0,
  fps: 0,
  levelDb: SILENCE_DB,
  floorDb: SILENCE_DB,
  peakDb: SILENCE_DB,
  onDb: SILENCE_DB,
};

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));
const pct = (p: number) => `${Math.round(Math.max(0, Math.min(1, p)) * 100)}%`;

/** How long the app must stay in the background before live mode pauses. */
const BACKGROUND_GRACE_MS = 1500;

export class LiveSession {
  private state: LiveState = {
    phase: 'preparing',
    status: null,
    heard: '',
    reply: '',
    hint: null,
    problem: null,
    voice: true,
    diag: INITIAL_DIAG,
  };
  private listeners = new Set<() => void>();

  private alive = false;
  /** Bumped to cancel an in-flight start(). */
  private gen = 0;
  /** Bumped to cancel an in-flight turn (interrupt, pause, dispose). */
  private turn = 0;
  private mode: 'off' | 'listening' | 'busy' = 'off';

  private mic: MicSession | null = null;
  private monitor: MicMonitor | null = null;
  private sourceIdx = 0;
  private micRecoveries = 0;
  private endpointer: Endpointer = createEndpointer({ sampleRate: MIC_SAMPLE_RATE });
  private lastDb = SILENCE_DB;
  private listenStartedAt = 0;
  private quietHintShown = false;
  private tick: ReturnType<typeof setInterval> | null = null;
  private lastDiagAt = 0;
  private badTicks = 0;
  private appStateSub: NativeEventSubscription | null = null;
  private bgGate: BackgroundGate | null = null;
  private paused = false;

  /** The assistant is in this conversation, not in the chat on the other screen. */
  private joined = false;
  /** Waiting for a yes or no: what is heard next answers that. */
  private answer: ((pcm: Int16Array | null) => void) | null = null;
  private voiceSid = 0;

  constructor(private readonly onLevel: (unit: number) => void) {}

  // ---- store ---------------------------------------------------------------

  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };

  getState = (): LiveState => this.state;

  private set(patch: Partial<LiveState>): void {
    if (!this.alive) return;
    this.state = { ...this.state, ...patch };
    for (const fn of this.listeners) fn();
  }

  // ---- lifecycle -----------------------------------------------------------

  /** Prepare models and permissions, open the mic and start listening. */
  async start(): Promise<void> {
    this.alive = true;
    const gen = ++this.gen;
    const current = () => this.alive && gen === this.gen;
    this.set({ phase: 'preparing', status: 'Getting ready…', problem: null, hint: null });

    if (!this.appStateSub) {
      // Through the gate, never directly: see backgroundGate.ts for the
      // start → permission sheet → "background" → pause → restart loop this
      // used to run on a real phone.
      this.bgGate = createBackgroundGate({
        graceMs: BACKGROUND_GRACE_MS,
        onPause: () => this.pause(),
        onResume: () => void this.resume(),
      });
      const gate = this.bgGate;
      this.appStateSub = AppState.addEventListener('change', (s) => gate.change(s));
    }

    const active = ModelManager.getActive();
    if (!active) {
      return this.fail({ kind: 'no-model', message: 'Download a model first, then come back.' });
    }

    if (!this.joined) {
      this.joined = true;
      void Engine.assistant.openChat([], { voice: true }).catch(() => {});
    }

    // Check first and only ask when needed: on Android, asking — even for a
    // permission already granted — opens the system permission activity.
    const perm = await getRecordingPermissionsAsync()
      .then((p) =>
        p.granted
          ? p
          : this.bgGate!.shielded(() => requestRecordingPermissionsAsync()),
      )
      .catch(() => null);
    if (!current()) return;
    if (!perm?.granted) {
      return this.fail({
        kind: 'permission',
        message: 'Microphone access is off. Allow it in Settings to talk to Whisper.',
      });
    }

    try {
      await SpeechService.loadWhisper((p) => {
        if (!current()) return;
        this.set({
          status:
            p.phase === 'downloading'
              ? `Downloading speech model… ${pct(p.progress)}`
              : 'Loading speech model…',
        });
      });
    } catch (e) {
      if (current()) this.fail({ kind: 'failed', message: errorText(e) });
      return;
    }
    if (!current()) return;

    // Voice: download/load before the mic opens, so the first reply does not
    // stall on it. Failure is not fatal — replies are then shown as text.
    await TtsSettings.init().catch(() => {});
    this.voiceSid = TtsSettings.get().voiceSid;
    let voice = true;
    try {
      await Tts.warmUp((p) => {
        if (current()) this.set({ status: `Downloading voice… ${pct(p.progress)}` });
      });
    } catch {
      voice = false;
    }
    if (!current()) return;
    this.set({
      voice,
      hint: voice ? null : "Voice isn't available right now — I'll show my replies as text.",
    });

    // Release any player left over from a voice preview or a chat reply
    // before the mic opens.
    Tts.stop();

    this.sourceIdx = 0;
    this.micRecoveries = 0;
    if (!(await this.openMicNow())) return;
    if (!current()) return;
    this.startTick();
    this.set({ status: null });
    this.listen();
  }

  /** Retry after a problem, keeping the conversation so far. */
  retry(): void {
    this.closeMic();
    this.mode = 'off';
    this.set({ problem: null, hint: null });
    void this.start();
  }

  /** Reopen the mic (the screen's "Restart microphone" action). */
  async restartMic(): Promise<void> {
    if (!this.alive) return;
    this.cancelTurn();
    this.sourceIdx = 0;
    this.micRecoveries = 0;
    this.set({ problem: null, hint: null, phase: 'preparing', status: 'Restarting microphone…' });
    if (!(await this.openMicNow())) return;
    this.startTick();
    this.set({ status: null });
    this.listen();
  }

  /** Tap on the flower: interrupt the assistant, or end the user's turn now. */
  tap(): void {
    const { phase } = this.state;
    if (phase === 'speaking' || phase === 'thinking' || phase === 'transcribing') {
      this.interrupt();
    } else if (phase === 'hearing' && this.mode === 'listening') {
      const ev = this.endpointer.finalize();
      if (ev) this.onEndpoint(ev);
    }
  }

  /** Stop everything for good (End button / screen unmount). */
  dispose(): void {
    this.cancelTurn();
    if (this.joined) {
      this.joined = false;
      Engine.openStoredChat(); // back to the chat on screen
    }
    this.alive = false;
    this.gen++;
    this.mode = 'off';
    this.stopTick();
    this.closeMic();
    this.appStateSub?.remove();
    this.appStateSub = null;
    this.bgGate?.dispose();
    this.bgGate = null;
    this.listeners.clear();
    // Free the voice models so a large chat model gets its RAM back; both
    // reload lazily on the next voice use.
    void SpeechService.unloadWhisper();
    void Tts.unload();
  }

  // ---- background ----------------------------------------------------------

  private pause(): void {
    if (!this.alive || this.paused || this.state.problem) return;
    // Android silences a background app's capture anyway; release the mic
    // and stop talking rather than streaming zeros.
    this.paused = true;
    this.gen++; // abandon an in-flight start()
    this.cancelTurn();
    this.mode = 'off';
    this.stopTick();
    this.closeMic();
    this.set({ phase: 'paused', status: 'Paused' });
  }

  private async resume(): Promise<void> {
    if (!this.alive || !this.paused) return;
    this.paused = false;
    await this.start();
  }

  // ---- mic -----------------------------------------------------------------

  private async openMicNow(): Promise<boolean> {
    this.closeMic();
    const src = SOURCES[this.sourceIdx]!;
    // Frames can lag behind a JS thread that was busy (a model load, a long
    // render), so a stall must last a few seconds before it counts.
    const monitor = createMicMonitor(Date.now(), { stallMs: 4000 });
    this.monitor = monitor;
    this.badTicks = 0;
    this.lastDb = SILENCE_DB;
    try {
      const session = await openMic(
        {
          onFrame: (pcm) => this.onFrame(pcm, monitor),
          onError: (e) => this.onMicError(e, monitor),
          onSilenced: (s) => monitor.nativeSilenced(s),
        },
        { source: src.id },
      );
      if (!this.alive || this.monitor !== monitor) {
        session.stop();
        return false;
      }
      this.mic = session;
      this.set({ diag: { ...this.state.diag, source: src.label, health: 'starting', frames: 0 } });
      return true;
    } catch (e) {
      if (this.alive && this.monitor === monitor) {
        this.fail({ kind: 'mic', message: errorText(e) });
      }
      return false;
    }
  }

  private closeMic(): void {
    this.mic?.stop();
    this.mic = null;
    this.monitor = null;
    this.onLevel(0);
  }

  private onFrame(pcm: Int16Array, monitor: MicMonitor): void {
    if (monitor !== this.monitor) return; // a late frame from a closed session
    const { db, maxAbs } = frameLevel(pcm);
    monitor.frame(Date.now(), durationMs(pcm.length, MIC_SAMPLE_RATE), maxAbs);
    this.lastDb = db;
    if (this.mode !== 'listening') return;
    this.onLevel(levelToUnit(db));
    const ev = this.endpointer.push(pcm);
    if (ev) this.onEndpoint(ev);
  }

  private onMicError(e: MicError, monitor: MicMonitor): void {
    if (monitor !== this.monitor || !this.alive) return;
    this.mic = null;
    if (e.code !== 'preempted' && this.micRecoveries < 1) {
      // One automatic reopen: a dead audio-server handle or a route change
      // usually recovers on a fresh AudioRecord.
      this.micRecoveries++;
      void this.openMicNow();
      return;
    }
    this.fail({ kind: 'mic', message: e.message });
  }

  private startTick(): void {
    this.stopTick();
    this.tick = setInterval(() => this.onTick(), TICK_MS);
  }

  private stopTick(): void {
    if (this.tick) clearInterval(this.tick);
    this.tick = null;
  }

  private onTick(): void {
    const monitor = this.monitor;
    if (!this.alive || !monitor) return;
    const now = Date.now();
    const health = monitor.assess(now);

    const bad = health === 'no-frames' || health === 'silenced' || health === 'stalled';
    // Require two consecutive bad readings: a JS thread busy for a moment can
    // deliver a backlog of frames just after a tick has already looked.
    this.badTicks = bad ? this.badTicks + 1 : 0;
    if (bad && this.badTicks >= 2) {
      this.badTicks = 0;
      if (this.sourceIdx < SOURCES.length - 1) {
        // Some devices deliver nothing (or zeros) on VOICE_RECOGNITION; the
        // plain MIC source is worth one try before giving up.
        this.sourceIdx++;
        void this.openMicNow();
        return;
      }
      this.fail({ kind: 'mic', message: MIC_MESSAGES[health as keyof typeof MIC_MESSAGES] });
      return;
    }

    if (this.mode === 'listening' && !this.endpointer.inSpeech()) {
      const s = this.endpointer.stats();
      if (
        !this.quietHintShown &&
        now - this.listenStartedAt >= QUIET_HINT_MS &&
        s.peakDb < s.onDb
      ) {
        this.quietHintShown = true;
        this.set({ hint: HINT_QUIET });
      }
    }

    if (now - this.lastDiagAt >= 500) {
      this.lastDiagAt = now;
      const s = this.endpointer.stats();
      this.set({
        diag: {
          source: SOURCES[this.sourceIdx]!.label,
          health,
          frames: monitor.frames(),
          fps: Math.round(monitor.fps(now)),
          levelDb: Math.round(this.lastDb),
          floorDb: Math.round(s.floorDb),
          peakDb: Math.round(s.peakDb),
          onDb: Math.round(s.onDb),
        },
      });
    }
  }

  // ---- turn-taking ---------------------------------------------------------

  private listen(): void {
    if (!this.alive) return;
    this.endpointer.reset();
    this.listenStartedAt = Date.now();
    this.quietHintShown = false;
    this.set({ phase: 'listening' });
    if (this.mic) {
      this.mode = 'listening';
      return;
    }
    // The mic was closed for playback (or lost): reopen it, then listen.
    this.mode = 'off';
    const my = this.turn;
    void this.openMicNow().then((ok) => {
      if (!ok || !this.alive || my !== this.turn) return;
      this.startTick();
      this.endpointer.reset();
      this.listenStartedAt = Date.now();
      this.mode = 'listening';
    });
  }

  private onEndpoint(ev: EndpointEvent): void {
    if (ev.type === 'speech-start') {
      this.set({ phase: 'hearing', hint: null });
    } else if (ev.type === 'discarded') {
      this.set({ phase: 'listening' });
    } else {
      this.mode = 'busy';
      this.onLevel(0);
      const answer = this.answer;
      this.answer = null;
      if (answer) answer(ev.pcm);
      else void this.runTurn(ev.pcm);
    }
  }

  private async runTurn(pcm: Int16Array): Promise<void> {
    const my = ++this.turn;
    const live = () => this.alive && my === this.turn;
    this.set({ phase: 'transcribing', hint: null });

    let text: string;
    try {
      text = await SpeechService.transcribe(pcm);
    } catch (e) {
      if (!live()) return;
      this.set({ hint: `Couldn't transcribe that (${errorText(e)}).` });
      this.listen();
      return;
    }
    if (!live()) return;
    if (!text) {
      this.set({ hint: HINT_NO_WORDS });
      this.listen();
      return;
    }

    this.set({ heard: text, reply: '', phase: 'thinking' });

    let voiceFailed = false;
    let speech: Tts.SpeechStream | null = null;
    const say = (words: string) => {
      if (!this.state.voice || voiceFailed) return;
      if (!speech) {
        // Release the mic before any audio player exists and reopen it after
        // playback (listen()). Earlier device testing found a live AudioPlayer
        // crashing AudioRecord on Android 14+ (see useVoiceInput), so no player
        // ever coexists with the recorder; the frames would be ignored while
        // speaking anyway, since VOICE_RECOGNITION has no echo cancellation.
        this.closeMic();
        this.set({ phase: 'speaking' });
        speech = Tts.speakStream(this.voiceSid, () => {
          voiceFailed = true;
        });
      }
      speech.push(words);
    };
    /** Let everything said so far be heard. False when the turn was cancelled meanwhile. */
    const finishSpeaking = async (): Promise<boolean> => {
      const s = speech;
      speech = null;
      if (s) {
        await s.end();
        // Let the speaker's tail die out before listening again.
        if (live()) await new Promise((r) => setTimeout(r, ECHO_TAIL_MS));
      }
      return live();
    };

    let reply = '';
    let captionTimer: ReturnType<typeof setTimeout> | null = null;
    const flush = () => {
      if (captionTimer) clearTimeout(captionTimer);
      captionTimer = null;
      if (live()) this.set({ reply: reply.trim() });
    };

    try {
      await Engine.ask(text, {
        onText: (words) => {
          if (!live()) return;
          reply += words;
          say(words); // audio is never delayed; only the caption is batched
          if (!captionTimer) captionTimer = setTimeout(flush, CAPTION_MS);
        },
        confirm: async (label) => {
          const question = askAloud(label);
          this.set({ reply: question });
          say(question);
          if (!(await finishSpeaking())) return false;
          const pcm = await new Promise<Int16Array | null>((resolve) => {
            this.answer = resolve;
            this.listen();
            this.set({ hint: `${question} Say yes or no.` });
          });
          if (!pcm || !live()) return false;
          this.set({ phase: 'transcribing', hint: null });
          const heard = await SpeechService.transcribe(pcm).catch(() => '');
          if (!live()) return false;
          this.set({ heard: heard || text, reply: '', phase: 'thinking' });
          return isYes(heard);
        },
      });
    } catch (e) {
      if (!live()) return;
      Tts.stop();
      if (captionTimer) clearTimeout(captionTimer);
      this.set({ hint: `Couldn't answer that (${errorText(e)}).` });
      this.listen();
      return;
    }
    if (!live()) return;
    flush();
    if (!(await finishSpeaking())) return;
    if (voiceFailed) {
      this.set({ voice: false, hint: "Voice playback failed — I'll show my replies as text." });
    }
    this.listen();
  }

  /** Cancel the in-flight turn: stop speech and generation. */
  private cancelTurn(): void {
    this.turn++;
    Tts.stop();
    Engine.assistant.stop();
    this.answer?.(null);
    this.answer = null;
  }

  private interrupt(): void {
    this.cancelTurn();
    this.listen();
  }

  private fail(problem: LiveProblem): void {
    if (!this.alive) return;
    this.cancelTurn();
    this.mode = 'off';
    this.stopTick();
    this.closeMic();
    this.set({ phase: 'error', problem, status: null });
  }
}
