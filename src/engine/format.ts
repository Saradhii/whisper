// How a conversation is written down for the model, in the form Gemma 4 was
// trained on.
//
// The native engine only knows one running text (see TextEngine.kt), so what a
// "user turn" or a "tool call" looks like is decided here. Everything is a pure
// string function, and the reader below turns the model's text back into words
// and tool calls while it streams. Other model families write the same things
// differently: see chatml.ts.

export type ToolParam = {
  type: 'string' | 'integer' | 'boolean';
  description?: string;
  enum?: readonly string[];
  optional?: boolean;
};

export type ToolSpec = {
  name: string;
  description: string;
  params: Record<string, ToolParam>;
};

export type ToolArgs = Record<string, string | number | boolean>;
export type ToolCall = { name: string; args: ToolArgs };

/** A finished turn of a stored conversation. */
export type Turn = { role: 'user' | 'assistant'; content: string };

// ---------------------------------------------------------------------------
// Writing

const Q = '<|"|>';

const declare = (t: ToolSpec): string => {
  const props = Object.entries(t.params)
    .map(([k, p]) => {
      const parts = [
        ...(p.description ? [`description:${Q}${p.description}${Q}`] : []),
        ...(p.enum ? [`enum:[${p.enum.map((e) => Q + e + Q).join(',')}]`] : []),
        `type:${Q}${p.type.toUpperCase()}${Q}`,
      ];
      return `${k}:{${parts.join(',')}}`;
    })
    .join(',');
  const required = Object.entries(t.params)
    .filter(([, p]) => !p.optional)
    .map(([k]) => Q + k + Q)
    .join(',');
  const params =
    (props ? `properties:{${props}},` : '') +
    (required ? `required:[${required}],` : '') +
    `type:${Q}OBJECT${Q}`;
  return `<|tool>declaration:${t.name}{description:${Q}${t.description}${Q},parameters:{${params}}}<tool|>`;
};

/** `{when:<|"|>7am<|"|>,percent:30,on:true}` → an object. */
function parseArgs(s: string): ToolArgs | null {
  const args: ToolArgs = {};
  let i = 0;
  while (i < s.length) {
    while (i < s.length && /[\s,]/.test(s[i]!)) i++;
    if (i >= s.length) break;
    const colon = s.indexOf(':', i);
    if (colon < 0) return null;
    const key = s.slice(i, colon).trim();
    i = colon + 1;
    if (s.startsWith(Q, i)) {
      const end = s.indexOf(Q, i + Q.length);
      if (end < 0) return null;
      args[key] = s.slice(i + Q.length, end);
      i = end + Q.length;
    } else {
      let end = s.indexOf(',', i);
      if (end < 0) end = s.length;
      args[key] = scalar(s.slice(i, end));
      i = end;
    }
  }
  return args;
}

const scalar = (raw: string): string | number | boolean => {
  const v = raw.trim();
  if (/^true$/i.test(v)) return true;
  if (/^false$/i.test(v)) return false;
  if (/^-?\d+(?:\.\d+)?$/.test(v)) return Number(v);
  return v.replace(/^"([\s\S]*)"$/, '$1');
};

/**
 * Text from outside (the user, a web page, a contact) must not be able to end
 * a turn or fake a tool result. Only the model's own markers are removed;
 * ordinary angle brackets, like HTML someone asks about, stay.
 */
const MARKERS = /<\|[\w"]+\|?>|<[\w"]+\|>/g;
const plain = (s: string): string => s.replace(MARKERS, ' ');

export type ToolResult = { name: string; result: string };
/** Everything about a model family's way of writing. */
export type PromptFormat = {
  /** Instructions and tools: evaluated once per app start. */
  preface(system: string, tools: ToolSpec[]): string;
  /** What a chat opens with: earlier turns, then the start of the user's turn. */
  open(history: Turn[]): string;
  /** The user's words, up to where the model starts to answer. */
  ask(text: string): string;
  /**
   * From the end of a reply to the start of the next user turn. The token that
   * ended the reply is already part of the model's state; `cut` says the reply
   * hit the length limit instead, so there is no such token yet.
   */
  next(cut: boolean): string;
  /** Tool results, up to where the model carries on. */
  results(rs: ToolResult[]): string;
  /** A tool result answered by the app itself, ready for the next user turn. */
  settled(rs: ToolResult[], reply: string): string;
  /** A whole turn that was answered elsewhere, from inside a user turn to the next one. */
  told(question: string, reply: string): string;
  /** How to read the model's text back. */
  reply: ReplyShape;
};
export type Span = { open: string; close: string };
export type ReplyShape = {
  call: Span;
  thought: Span;
  /** A model that says its answer, this, and its answer again. What follows it is not shown. */
  again?: string;
  /** Everything that can end a turn; never shown. */
  ends: readonly string[];
  /** Finds the name in a call that is still being written. */
  calling: RegExp;
  /** What is between `call.open` and `call.close`. Empty when it makes no sense. */
  parse(body: string): ToolCall[];
};

const results = (rs: ToolResult[]): string =>
  rs
    .map((r) => `<|tool_response>response:${r.name}{value:${Q}${plain(r.result)}${Q}}<tool_response|>`)
    .join('');

/** Gemma 4. */
export const format: PromptFormat = {
  preface: (system, tools) =>
    `<|turn>system\n${system}${tools.length ? '\n\n' + tools.map(declare).join('') : ''}<turn|>\n`,
  open: (history) =>
    history
      .map((t) => `<|turn>${t.role === 'user' ? 'user' : 'model'}\n${plain(t.content).trim()}<turn|>\n`)
      .join('') + '<|turn>user\n',
  ask: (text) => `${plain(text).trim()}<turn|>\n<|turn>model\n`,
  next: (cut) => `${cut ? '<turn|>' : ''}\n<|turn>user\n`,
  results,
  settled: (rs, reply) => `${results(rs)}${plain(reply)}<turn|>\n<|turn>user\n`,
  told: (question, reply) =>
    `${plain(question).trim()}<turn|>\n<|turn>model\n${plain(reply).trim()}<turn|>\n<|turn>user\n`,
  reply: {
    call: { open: '<|tool_call>', close: '<tool_call|>' },
    thought: { open: '<|channel>', close: '<channel|>' },
    ends: ['<turn|>', '<|tool_response>'],
    calling: /call:([\w.]+)\{/,
    parse: parseCall,
  },
};

// ---------------------------------------------------------------------------
// Reading the model's text back

function parseCall(body: string): ToolCall[] {
  const m = /^\s*(?:call:)?([\w.]+)\s*\{([\s\S]*)\}\s*$/.exec(body);
  const args = m && parseArgs(m[2]!);
  return args ? [{ name: m[1]!, args }] : [];
}

/**
 * Splits a streamed reply into the words to show and the tools to run.
 *
 * Markers arrive in pieces, so text that could still turn into one is held
 * back until it is settled; everything else is passed on at once.
 */
export class ReplyReader {
  readonly calls: ToolCall[] = [];
  text = '';
  private buf = '';
  private inside: Span | null = null;
  private announced = false;
  private saidIt = false;
  private readonly spans: Span[];
  private readonly longest: number;

  constructor(
    private readonly onText: (s: string) => void,
    /** The model has begun a call; its arguments are still being written. */
    private readonly onCall: (name: string) => void = () => {},
    private readonly shape: ReplyShape = format.reply,
  ) {
    this.spans = [shape.call, shape.thought, ...[...shape.ends, ...(shape.again ? [shape.again] : [])].map((open) => ({ open, close: '' }))];
    this.longest = Math.max(...this.spans.map((m) => m.open.length)) - 1;
  }

  push(chunk: string): void {
    this.buf += chunk;
    this.drain(false);
  }

  finish(): void {
    this.drain(true);
  }

  private drain(last: boolean): void {
    for (;;) {
      if (this.inside) {
        const end = this.buf.indexOf(this.inside.close);
        if (end < 0) {
          if (this.inside === this.shape.call && !this.announced) {
            const name = this.shape.calling.exec(this.buf)?.[1];
            if (name) {
              this.announced = true;
              this.onCall(name);
            }
          }
          // A call whose closing marker was swallowed as the end of the turn
          // is still a whole call.
          if (last && this.inside === this.shape.call) this.take(this.buf);
          if (last) this.buf = '';
          return;
        }
        const body = this.buf.slice(0, end);
        this.buf = this.buf.slice(end + this.inside.close.length);
        if (this.inside === this.shape.call) this.take(body);
        this.inside = null;
        this.announced = false;
        continue;
      }

      // The earliest marker in what is left, if any.
      let at = -1;
      let found: Span | null = null;
      for (const m of this.spans) {
        const i = this.buf.indexOf(m.open);
        if (i >= 0 && (at < 0 || i < at)) {
          at = i;
          found = m;
        }
      }
      if (found) {
        this.show(this.buf.slice(0, at));
        this.buf = this.buf.slice(at + found.open.length);
        if (found.close) this.inside = found;
        else if (found.open === this.shape.again && this.text.trim()) this.saidIt = true;
        continue;
      }

      const keep = last ? 0 : this.maybeMarker();
      this.show(this.buf.slice(0, this.buf.length - keep));
      this.buf = this.buf.slice(this.buf.length - keep);
      return;
    }
  }

  /** Length of the tail that could be the start of a marker. */
  private maybeMarker(): number {
    for (let n = Math.min(this.longest, this.buf.length); n > 0; n--) {
      const tail = this.buf.slice(-n);
      if (this.spans.some((m) => m.open.startsWith(tail))) return n;
    }
    return 0;
  }

  private show(s: string): void {
    if (this.saidIt) return;
    // Models like to start with a blank line, and leave one before a call.
    const out = this.text ? s : s.trimStart();
    if (!out) return;
    this.text += out;
    this.onText(out);
  }

  private take(body: string): void {
    this.calls.push(...this.shape.parse(body));
  }
}
