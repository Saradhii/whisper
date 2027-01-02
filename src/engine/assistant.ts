// One message in, one answer out.
//
// The model reads the user's message once and either starts talking or calls a
// tool; there is no separate planning step. An action that worked answers for
// itself and the turn is over. Only a lookup the model has to read (a web
// page, a calendar) goes back to it for a reply.
//
// Everything that can happen while nobody is waiting does: the instructions
// are evaluated at load, a chat is opened before it is typed into, and the
// step from one turn to the next is written as soon as a reply ends. What is
// left when a message is sent is the message itself.
import { Closing } from './closing';
import { format as gemma4, ReplyReader, type PromptFormat, type ToolCall, type Turn } from './format';
import type { LoadInfo, LoadOptions, NativeEngine, StepStats, Style } from './native.types';
import { AskUser, isTool, prepareCall, caveat, TOOL_SPECS, type Device, type Outcome } from './tools';

export type ToolStatus = 'running' | 'done' | 'denied' | 'error';

export type Hooks = {
  onText(text: string): void;
  /** The model is writing a call to this tool: known well before it can run. */
  onIntent?(name: string): void;
  onTool?(e: { name: string; label: string; status: ToolStatus }): void;
  /** Ask the user before an action. Missing: such actions are declined. */
  confirm?(label: string, name: string): Promise<boolean>;
};

export type TraceStep =
  | { kind: 'model'; stats: StepStats; wrote: string }
  | { kind: 'tool'; name: string; args: unknown; result: string; ms: number };

export type Reply = {
  text: string;
  stopped: boolean;
  /** The reply ran into the length limit. */
  cut: boolean;
  steps: TraceStep[];
};

export type Preferences = {
  style: Style & { maxTokens: number };
  /** The user's own instructions, from Settings. */
  extra?: string;
};
type Options = Preferences & { contextTokens: number };

/** Model steps in one turn. "Look it up, then act on it" takes three. */
const MAX_STEPS = 5;
/** Kept free for the next message and what tools bring back. */
const TURN_RESERVE = 700;

const now = () => new Date();
const approxTokens = (s: string): number => Math.ceil(s.length / 3.5) + 6;

export function systemPrompt(date: Date, extra = '', tools = true): string {
  const day = date.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
  return [
    `You are Whisper, a private assistant that runs on the user's phone. Today is ${day}. ` +
      'Reply in one or two short, friendly sentences unless the user asks for more.' +
      (tools ? TOOL_ADVICE : ''),
    ...(extra.trim() ? [`The user's instructions: ${extra.trim()}`] : []),
  ].join('\n\n');
}

// Chosen by comparing wordings on the real model. Without the examples it
// reaches for a tool at the first name or question it sees.
const TOOL_ADVICE = `\
 Answer questions yourself: you know facts, how-tos, recipes, history, science and maths. \
Use a tool only when the user wants something done on the phone, asks what is in their calendar, \
contacts or files, or needs live information. \
Remember what the user tells you in this chat, and use it.

Examples:
"How tall is Everest?" - you know this: answer.
"What can I cook tonight?" - you know recipes: suggest a dish.
"My friend moved to Delhi" - just talk about it.
Then "Where does my friend live?" - Delhi, as they said.
"Will it rain today?" - web_search.
"What's Tom's number?" - find_contact.`;

export const VOICE_NOTE =
  "(This is a spoken conversation. Answer in one or two short sentences that sound natural out loud: no lists, symbols or emoji.)\n";

/** The message asks for more than one thing, so one action may not be all. */
const hasMore = (s: string): boolean => /\b(?:and|then|also|after that|plus)\b|[;&]/i.test(s);

/** Added to the result of an action when the request may ask for more. */
const ALREADY_TOLD = ' The user has been told this. Do what is left of the request. If nothing is left, write only OK.';

export class Assistant {
  private options: Options | null = null;
  /** What the native side has evaluated: instructions, tools and style. */
  private prepared = '';
  private prefaceTokens = 0;
  private turns: Turn[] = [];
  private voice = false;
  /** False once the native chat no longer matches `turns`. */
  private open = false;
  private position = 0;
  /** Which conversation this is. A turn that outlives its own leaves no trace. */
  private chat = 0;
  /** The latest turn. Each has its own flag, so a new one cannot revive the last. */
  private turn = { stopped: false };
  private asking = 0;
  /** Native steps run in the order they were asked for. */
  private queue: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly native: NativeEngine,
    private readonly device: Device,
    private readonly clock: () => Date = now,
    private readonly format: PromptFormat = gemma4,
  ) {}

  get isBusy(): boolean {
    return this.asking > 0;
  }

  private need(): Options {
    if (!this.options) throw new Error('No model is loaded.');
    return this.options;
  }

  private enqueue<T>(work: () => Promise<T>): Promise<T> {
    const run = this.queue.then(work, work);
    this.queue = run.catch(() => {});
    return run;
  }

  /**
   * Load a model and get it ready for the first message. Messages sent in the
   * meantime wait their turn. The conversation carries over from the last model.
   */
  load(model: LoadOptions & { contextTokens: number }, preferences: Preferences | Promise<Preferences>): Promise<LoadInfo> {
    return this.enqueue(async () => {
      this.options = null;
      this.prepared = '';
      this.open = false;
      const info = await this.native.load(model);
      this.options = { ...(await preferences), contextTokens: model.contextTokens };
      await this.prepare();
      return info;
    });
  }

  /** Bring the instructions up to date (a new day, new settings). Costs nothing when nothing changed. */
  refresh(changes: Partial<Preferences> = {}): Promise<void> {
    return this.enqueue(async () => {
      if (!this.options) return;
      this.options = { ...this.options, ...changes };
      await this.prepare();
    });
  }

  private async prepare(): Promise<void> {
    const o = this.need();
    const preface = this.format.preface(systemPrompt(this.clock(), o.extra), TOOL_SPECS);
    const wanted = JSON.stringify([preface, o.style]);
    if (wanted !== this.prepared) {
      this.prepared = '';
      this.open = false;
      this.prefaceTokens = (await this.native.setPreface(preface, o.style)).position;
      this.prepared = wanted;
    }
    if (!this.open) await this.reopen();
  }

  private async reopen(): Promise<void> {
    const o = this.need();
    // Keep the latest turns that fit in about half of what is left.
    const room = (o.contextTokens - o.style.maxTokens - this.prefaceTokens) / 2;
    let start = this.turns.length;
    for (let used = 0; start > 0; start--) {
      used += approxTokens(this.turns[start - 1]!.content);
      if (used > room) break;
    }
    if (this.turns[start]?.role === 'assistant') start++;
    this.turns = this.turns.slice(start);
    const s = await this.native.open(this.format.open(this.turns) + (this.voice ? VOICE_NOTE : ''));
    this.position = s.position;
    this.open = true;
  }

  /** Switch to a conversation. Returns once a message can be answered at full speed. */
  openChat(history: Turn[], { voice = false } = {}): Promise<void> {
    this.stop();
    this.chat++;
    this.turns = history.filter((t) => t.content.trim());
    this.voice = voice;
    this.open = false;
    return this.enqueue(async () => {
      if (this.options && !this.open) await this.prepare();
    });
  }

  async ask(message: string, hooks: Hooks): Promise<Reply> {
    this.asking++;
    const turn = (this.turn = { stopped: false });
    const { chat } = this;
    try {
      return await this.enqueue(async () =>
        chat === this.chat ? this.answer(message, hooks, turn) : { text: '', stopped: true, cut: false, steps: [] },
      );
    } finally {
      this.asking--;
    }
  }

  private async answer(message: string, hooks: Hooks, turn: { stopped: boolean }): Promise<Reply> {
    const o = this.need();
    await this.prepare();

    const size = approxTokens(message);
    if (size > o.contextTokens - o.style.maxTokens - this.prefaceTokens) {
      throw new Error('That message is too long for this model. Try a shorter one.');
    }
    if (this.position + size + o.style.maxTokens > o.contextTokens && this.turns.length) {
      // Does not fit behind this much history: start again with less of it.
      this.turns = this.turns.slice(-4);
      await this.reopen();
    }

    const reply: Reply = { text: '', stopped: false, cut: false, steps: [] };
    const say = (s: string) => {
      const t = reply.text && !/\s$/.test(reply.text) ? ` ${s}` : s;
      reply.text += t;
      hooks.onText(t);
    };
    /** Pass on what an action has to say, once. */
    const told = new Set<string>();
    const tell = (s: string) => {
      if (!told.has(s)) say(s);
      told.add(s);
    };
    const { turns, chat } = this;
    let heard = [...turns.slice(-6).map((t) => t.content), message].join('\n');
    const done = new Map<string, string>();
    let input = this.format.ask(message);
    /** What the native side still has to be told before the next turn. */
    let closing: string | null = null;
    let owed = '';

    try {
      for (let step = 0; step < MAX_STEPS && closing === null; step++) {
        if (turn.stopped) {
          reply.stopped = true;
          break;
        }
        const show = (s: string) => {
          reply.text += s;
          hooks.onText(s);
        };
        // Behind an action the model may only add what is new.
        let joined = false;
        const closer = told.size
          ? new Closing((s) => {
              if (joined) show(s);
              else say(s.trimStart());
              joined = true;
            }, !!owed)
          : null;
        const reader = new ReplyReader(
          (s) => (closer ? closer.push(s) : show(s)),
          (name) => hooks.onIntent?.(name),
          this.format.reply,
        );
        const before = reply.text;
        const stats = await this.native.generate(input, (s) => reader.push(s));
        reader.finish();
        closer?.finish();
        this.position = stats.position;
        reply.steps.push({ kind: 'model', stats, wrote: reply.text.slice(before.length) });
        if (stats.stopped || turn.stopped) {
          reply.stopped = true;
          break;
        }

        if (!reader.calls.length) {
          reply.cut = stats.outputTokens >= o.style.maxTokens;
          // A lookup the model had nothing to add to still has an answer.
          if (owed && !reply.text.slice(before.length).trim()) say(owed);
          closing = this.format.next(reply.cut);
          break;
        }

        const outcomes: (Outcome & { name: string; final: boolean })[] = [];
        for (const call of reader.calls) {
          outcomes.push({ name: call.name, ...(await this.run(call, message, heard, done, hooks, reply)) });
          if (turn.stopped) break;
        }
        if (turn.stopped) {
          reply.stopped = true;
          break;
        }
        const words = outcomes.flatMap((x) => x.say ?? []);
        const last = outcomes.some((x) => x.final) || step === MAX_STEPS - 1;
        if (last || (words.length === outcomes.length && !hasMore(message))) {
          if (!words.length) words.push("I couldn't finish that. Try asking for one thing at a time.");
          words.forEach(tell);
          closing = this.format.settled(outcomes, words.join(' '));
          break;
        }
        words.forEach(tell);
        const found = outcomes.filter((x) => x.say === undefined).map((x) => x.result);
        // A lookup before an action was there to serve it; one after it is a question.
        if (found.length || words.length) owed = found.join('\n');
        heard += `\n${outcomes.map((x) => x.result).join('\n')}`; // an address a lookup found may be used
        input = this.format.results(outcomes.map((x) => (x.say === undefined ? x : { name: x.name, result: x.result + ALREADY_TOLD })));
      }
    } catch (e) {
      this.open = false;
      throw e;
    } finally {
      if (chat === this.chat && reply.text.trim()) {
        turns.push({ role: 'user', content: message }, { role: 'assistant', content: reply.text.trim() });
      }
      if (chat === this.chat) this.settle(reply.stopped ? null : closing);
    }
    return reply;
  }

  /** Answer a question about a picture. The chat remembers the words, not the picture. */
  async look(question: string, image: string, hooks: Pick<Hooks, 'onText'>): Promise<Reply> {
    this.asking++;
    const turn = (this.turn = { stopped: false });
    const { chat } = this;
    const asked = question.trim() || 'What is in this picture?';
    try {
      return await this.enqueue(async () => {
        const reply: Reply = { text: '', stopped: false, cut: false, steps: [] };
        if (turn.stopped || chat !== this.chat) return { ...reply, stopped: true };
        await this.prepare();
        const stats = await this.native.describe(systemPrompt(this.clock(), this.need().extra, false), asked, image, (s) => {
          reply.text += s;
          hooks.onText(s);
        });
        reply.stopped = stats.stopped || turn.stopped;
        reply.steps.push({ kind: 'model', stats, wrote: reply.text });
        if (chat === this.chat) {
          const told = `(The user showed you a picture.) ${asked}`;
          if (reply.text.trim()) {
            this.turns.push({ role: 'user', content: told }, { role: 'assistant', content: reply.text.trim() });
          }
          this.settle(reply.stopped || !reply.text.trim() ? null : this.format.told(told, reply.text));
        }
        return reply;
      });
    } finally {
      this.asking--;
    }
  }

  /** Get ready for the next message, in the background. */
  private settle(closing: string | null): void {
    const o = this.need();
    if (closing === null) this.open = false;
    void this.enqueue(async () => {
      if (!this.options) return;
      if (this.open && closing !== null) {
        if (this.position + o.style.maxTokens + TURN_RESERVE > o.contextTokens) {
          this.open = false;
        } else {
          this.position = (await this.native.append(closing)).position;
        }
      }
      if (!this.open) await this.prepare();
    }).catch(() => {
      this.open = false; // the next message opens the chat again
    });
  }

  private async run(
    call: ToolCall,
    message: string,
    heard: string,
    done: Map<string, string>,
    hooks: Hooks,
    reply: Reply,
  ): Promise<Outcome & { final: boolean }> {
    const started = Date.now();
    const finish = (out: Outcome, final = false) => {
      reply.steps.push({ kind: 'tool', name: call.name, args: call.args, result: out.result, ms: Date.now() - started });
      return { ...out, final };
    };
    if (!isTool(call.name)) return finish({ result: `There is no tool called ${call.name}.` });

    // The same call twice in one turn is the model going round in circles.
    const key = JSON.stringify([call.name, call.args]);
    const before = done.get(key);
    if (before !== undefined) return finish({ result: before, say: before }, true);

    let label = '';
    try {
      const p = prepareCall(call.name, call.args, this.clock(), heard);
      label = p.label;
      if (p.confirm) {
        const allowed = hooks.confirm ? await hooks.confirm(label, p.name) : false;
        if (!allowed) {
          hooks.onTool?.({ name: p.name, label, status: 'denied' });
          return finish({ result: 'The user said no. Nothing was done.', say: "Okay, I won't." }, true);
        }
      }
      hooks.onTool?.({ name: p.name, label, status: 'running' });
      const out = await p.run(this.device);
      if (out.say) {
        const note = caveat(p.name, message, this.turns.at(-1)?.content ?? '');
        out.say += note;
        out.result += note;
      }
      hooks.onTool?.({ name: p.name, label, status: 'done' });
      done.set(key, out.say ?? out.result);
      return finish(out);
    } catch (e) {
      const why = e instanceof Error ? e.message : String(e);
      if (label) hooks.onTool?.({ name: call.name, label, status: e instanceof AskUser ? 'done' : 'error' });
      return finish({ result: why, say: why }, true);
    }
  }

  /** Stop talking. The chat stays usable. */
  stop(): void {
    this.turn.stopped = true;
    if (this.isBusy) this.native.stop();
  }

  /** Free the model. `still` is asked when it is actually about to happen; false means it was not. */
  unload(still: () => boolean = () => true): Promise<boolean> {
    return this.enqueue(async () => {
      if (!still()) return false;
      this.options = null;
      this.prepared = '';
      this.open = false;
      await this.native.unload();
      return true;
    });
  }
}
