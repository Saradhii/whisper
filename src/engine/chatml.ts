// How a conversation is written down for models other than Gemma: Qwen, LFM and
// MiniCPM. They share the turns (ChatML) and differ in how tools are listed and
// called, as each one's own chat template does it.
//
// The app does not use these yet. They are here to measure other models with
// the same tools and the same requests (testing/assistant.real.test.ts).
import type { PromptFormat, ReplyShape, ToolArgs, ToolCall, ToolResult, ToolSpec } from './format';

// ---------------------------------------------------------------------------
// Writing

/** JSON with a space behind "," and ":", which is what these models saw in training. */
const json = (v: unknown): string => {
  if (Array.isArray(v)) return `[${v.map(json).join(', ')}]`;
  if (v && typeof v === 'object') {
    return `{${Object.entries(v)
      .filter(([, x]) => x !== undefined)
      .map(([k, x]) => `${JSON.stringify(k)}: ${json(x)}`)
      .join(', ')}}`;
  }
  return JSON.stringify(v);
};

const schema = (t: ToolSpec) => ({
  name: t.name,
  description: t.description,
  parameters: {
    type: 'object',
    properties: Object.fromEntries(
      Object.entries(t.params).map(([k, p]) => [k, { type: p.type, description: p.description, enum: p.enum }]),
    ),
    required: Object.entries(t.params)
      .filter(([, p]) => !p.optional)
      .map(([k]) => k),
  },
});
const bare = (tools: ToolSpec[], between = '\n'): string => tools.map((t) => json(schema(t))).join(between);
const wrapped = (tools: ToolSpec[]): string =>
  tools.map((t) => json({ type: 'function', function: schema(t) })).join('\n');

/** Text from outside must not be able to end a turn or fake a tool result. */
const MARKERS = /<\|\w+\|>|<\/?(?:tool_call|tool_response|think)>/g;
const plain = (s: string): string => s.replace(MARKERS, ' ');

type Family = {
  /** The system turn, given the instructions and the tools. */
  system(instructions: string, tools: ToolSpec[]): string;
  /** Who tool results come from, and how they are wrapped. */
  resultRole: 'user' | 'tool';
  result(text: string): string;
  /** Written at the start of a reply so the model answers without thinking first. */
  noThought: string;
  calls: Pick<ReplyShape, 'call' | 'calling' | 'parse'>;
};

const START = '<|im_start|>';
const END = '<|im_end|>';

function chatml(x: Family): PromptFormat {
  const reply = `${START}assistant\n${x.noThought}`;
  const user = `${START}user\n`;
  const back = (rs: ToolResult[]) =>
    `\n${START}${x.resultRole}\n${rs.map((r) => x.result(plain(r.result))).join('\n')}${END}\n${reply}`;
  return {
    preface: (system, tools) => `${START}system\n${tools.length ? x.system(system, tools) : system}${END}\n`,
    open: (history) =>
      history
        .map((t) => `${t.role === 'user' ? user : reply}${plain(t.content).trim()}${END}\n`)
        .join('') + user,
    ask: (text) => `${plain(text).trim()}${END}\n${reply}`,
    next: (cut) => `${cut ? END : ''}\n${user}`,
    results: back,
    settled: (rs, said) => `${back(rs)}${plain(said)}${END}\n${user}`,
    told: (question, said) => `${plain(question).trim()}${END}\n${reply}${plain(said).trim()}${END}\n${user}`,
    reply: { ...x.calls, thought: { open: '<think>', close: '</think>' }, again: '</think>', ends: [END, '<|endoftext|>'] },
  };
}

// ---------------------------------------------------------------------------
// Reading calls

const TAGS = { open: '<tool_call>', close: '</tool_call>' };
const isScalar = (v: unknown): v is string | number | boolean => ['string', 'number', 'boolean'].includes(typeof v);

/** `{"name": "set_torch", "arguments": {"on": true}}` */
export function parseJsonCall(body: string): ToolCall[] {
  let v: unknown;
  try {
    v = JSON.parse(body.trim());
  } catch {
    return [];
  }
  const { name, arguments: given } = (v ?? {}) as { name?: unknown; arguments?: unknown };
  if (typeof name !== 'string') return [];
  const args = given && typeof given === 'object' ? Object.entries(given).filter(([, x]) => isScalar(x)) : [];
  return [{ name, args: Object.fromEntries(args) as ToolArgs }];
}

/** Values come as text; tools.ts reads numbers and yes or no out of text. */
function tagged(body: string, param: RegExp, unwrap: (s: string) => string): ToolArgs {
  const args: ToolArgs = {};
  for (const m of body.matchAll(param)) args[m[1]!] = unwrap(m[2]!);
  return args;
}

/** `<function=set_torch>\n<parameter=on>\ntrue\n</parameter>\n</function>` */
export function parseFunctionTag(body: string): ToolCall[] {
  const name = /<function=([\w.]+)>/.exec(body)?.[1];
  return name ? [{ name, args: tagged(body, /<parameter=(\w+)>([\s\S]*?)<\/parameter>/g, (s) => s.trim()) }] : [];
}

/** `set_torch"><param name="on">true</param>`, from behind `<function name="`. */
export function parseNamedTag(body: string): ToolCall[] {
  const name = /^([\w.]+)"/.exec(body)?.[1];
  const unwrap = (s: string) => /^\s*<!\[CDATA\[([\s\S]*)\]\]>\s*$/.exec(s)?.[1] ?? s.trim();
  return name ? [{ name, args: tagged(body, /<param name="(\w+)">([\s\S]*?)<\/param>/g, unwrap) }] : [];
}

/** `[set_alarm(when="7am"), set_torch(on=True)]` */
export function parsePythonCalls(body: string): ToolCall[] {
  const calls: ToolCall[] = [];
  const token = /\s*(?:([\w.]+)\s*\(|(\w+)\s*=\s*(?:"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'|([^,()'"\s]+))|[[\](),])/y;
  let m: RegExpExecArray | null;
  while (token.lastIndex < body.trimEnd().length && (m = token.exec(body))) {
    const [, name, key, double, single, word] = m;
    if (name) calls.push({ name, args: {} });
    const into = calls.at(-1);
    if (!key || !into) continue;
    const quoted = double ?? single;
    if (quoted !== undefined) into.args[key] = quoted.replace(/\\(.)/g, (_, c: string) => (c === 'n' ? '\n' : c));
    else if (/^(?:true|false)$/i.test(word!)) into.args[key] = /^true$/i.test(word!);
    else into.args[key] = Number.isNaN(Number(word)) ? word! : Number(word);
  }
  return calls;
}

// ---------------------------------------------------------------------------
// The families

const inTags = (s: string) => `<tool_response>\n${s}\n</tool_response>`;
const EMPTY_THOUGHT = '<think>\n\n</think>\n\n';
const functionTag = { call: TAGS, calling: /<function=([\w.]+)>/, parse: parseFunctionTag };

/** Qwen3, and the Bonsai models made from it. */
export const qwen3 = chatml({
  system: (s, tools) =>
    `${s}\n\n# Tools\n\nYou may call one or more functions to assist with the user query.\n\n` +
    `You are provided with function signatures within <tools></tools> XML tags:\n<tools>\n${wrapped(tools)}\n</tools>\n\n` +
    'For each function call, return a json object with function name and arguments within <tool_call></tool_call> XML tags:\n' +
    '<tool_call>\n{"name": <function-name>, "arguments": <args-json-object>}\n</tool_call>',
  resultRole: 'user',
  result: inTags,
  noThought: EMPTY_THOUGHT,
  calls: { call: TAGS, calling: /"name":\s*"([\w.]+)"/, parse: parseJsonCall },
});

export const qwen35 = chatml({
  system: (s, tools) =>
    `# Tools\n\nYou have access to the following functions:\n\n<tools>\n${wrapped(tools)}\n</tools>\n\n` +
    'If you choose to call a function ONLY reply in the following format with NO suffix:\n\n' +
    '<tool_call>\n<function=example_function_name>\n<parameter=example_parameter_1>\nvalue_1\n</parameter>\n' +
    '<parameter=example_parameter_2>\nThis is the value for the second parameter\nthat can span\nmultiple lines\n' +
    '</parameter>\n</function>\n</tool_call>\n\n<IMPORTANT>\nReminder:\n' +
    '- Function calls MUST follow the specified format: an inner <function=...></function> block must be nested within <tool_call></tool_call> XML tags\n' +
    '- Required parameters MUST be specified\n' +
    '- You may provide optional reasoning for your function call in natural language BEFORE the function call, but NOT after\n' +
    '- If there is no function call available, answer the question like normal with your current knowledge and do not tell the user about function calls\n' +
    `</IMPORTANT>\n\n${s}`,
  resultRole: 'user',
  result: inTags,
  noThought: EMPTY_THOUGHT,
  calls: functionTag,
});

export const lfm3 = chatml({
  system: (s, tools) => `${s}\n\n<tools>\n${bare(tools)}\n</tools>`,
  resultRole: 'tool',
  result: inTags,
  noThought: '<think></think>',
  calls: functionTag,
});

export const lfm25 = chatml({
  system: (s, tools) => `${s}\nList of tools: [${bare(tools, ', ')}]`,
  resultRole: 'tool',
  result: (s) => s,
  noThought: '',
  calls: {
    call: { open: '<|tool_call_start|>', close: '<|tool_call_end|>' },
    calling: /^\[?([\w.]+)\(/,
    parse: parsePythonCalls,
  },
});

export const minicpm5 = chatml({
  system: (s, tools) =>
    `${s}\n\n# Tools\n\nYou are provided with function signatures within <tools></tools> XML tags:\n<tools>\n${wrapped(tools)}\n</tools>\n\n` +
    'Tool usage guidelines:\n- You may call zero or more functions. If no function calls are needed, just answer normally and do not include any <function ... </function>.\n' +
    '- When calling a function, return an XML object within <function ... </function> using:\n' +
    '<function name="function-name"><param name="param-name">param-value</param></function>\n' +
    '- param-value may be multi-line. If it contains <, & or newline characters, wrap it in a CDATA block: <param name="param-name"><![CDATA[...multi-line value...]]></param>',
  resultRole: 'user',
  result: inTags,
  noThought: EMPTY_THOUGHT,
  calls: {
    call: { open: '<function name="', close: '</function>' },
    calling: /^([\w.]+)"/,
    parse: parseNamedTag,
  },
});
