import * as Device from 'expo-device';
import * as ImagePicker from 'expo-image-picker';
import { activateKeepAwakeAsync, deactivateKeepAwake } from 'expo-keep-awake';
import { router } from 'expo-router';
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import * as Clipboard from 'expo-clipboard';
import {
  ActivityIndicator,
  Alert,
  FlatList,
  Linking,
  Share,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { KeyboardAvoidingView } from 'react-native-keyboard-controller';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Ionicons } from '@expo/vector-icons';

import { openingPrompt, runAgent, type AgentEvent } from '@/src/agent/loop';
import { agentPrefix, localDate, toolPromptReserve } from '@/src/agent/prompt';
import { TOOLS } from '@/src/agent/tools';
import * as Trace from '@/src/agent/trace';
import Composer from '@/src/chat/Composer';
import DrawerMenu from '@/src/chat/DrawerMenu';
import { LiveElapsed, ThinkingBubble } from '@/src/chat/ChatOrb';
import {
  AssistantMessage,
  ConfirmCard,
  ErrorBubble,
  PlanRow,
  ToolChip,
  UserBubble,
} from '@/src/chat/MessageRows';
import type { ThinkingPhase } from '@/src/chat/orbPhase';
import { ensureVerified } from '@/src/models/verifyModel';
import { Touchable, useTheme, useThemedStyles, type Colors } from '@/src/theme';
import * as Tts from '@/src/voice/tts/TtsService';
import * as TtsStore from '@/src/voice/tts/TtsStore';
import { useVoiceInput } from '@/src/voice/useVoiceInput';
import { splitThinking } from '@/src/chat/thinking';
import { estimateTokens, trimStart, type CountedMessage } from '@/src/chat/historyBudget';
import * as ChatStore from '@/src/chat/store';
import { usePerfHarness } from '@/src/dev/perfHarness';
import { engineFor, unloadAll, type ChatMessage, type Engine } from '@/src/engines';
import { humanizeLoadError } from '@/src/models/loadErrors';
import * as ModelManager from '@/src/models/ModelManager';
import * as Settings from '@/src/settings/store';

// The transcript row model and every transition over it live in chat/rows.ts —
// pure functions on an array, so the mutations (a confirmation card becoming a
// running chip becoming a settled one) are unit-tested rather than buried in
// setState updaters where they silently swallowed the model's answer.
import {
  appendText,
  applyToolEvent,
  cancelConfirms,
  isMachinery,
  resolveConfirm,
  stampTiming,
  toStored,
  type UiMessage,
} from '@/src/chat/rows';

// Message ids are prefixed with a per-launch tag so ids minted this session
// can never collide with ids restored from a previous session's conversation.
let msgSeq = 0;
const launchTag = Date.now().toString(36);
const uid = () => `m${launchTag}-${++msgSeq}`;
// Wall clock for message timestamps. Only ever called from event handlers and
// turn callbacks, never during render; react-hooks/purity cannot tell those
// apart from render code inside the component, so the read lives out here.
const wallClock = () => Date.now();

// Stable system prompt for the plain-chat path (agent turns build their own).
// Date only, no time-of-day: llama.cpp reuses the KV cache for the longest
// byte-stable prompt prefix, so a changing prefix would force a full re-prefill
// every single turn. User instructions are equally stable between edits.
//
// The date comes from `localDate`, NOT `toISOString()`. This line used to read
// `now.toISOString().slice(0, 10)`, which is UTC: in IST (+05:30) that tells
// the model it is still yesterday for the first five and a half hours of every
// day, so a chat at 01:00 on the 5th was told the date was the 4th. prompt.ts
// had already hit this and written `localDate` for it; the plain-chat path
// simply never used it. Sharing the helper is what stops the two paths
// disagreeing about what day it is.
const chatSystemPrompt = (now: Date, personaExtra: string) =>
  `You are Whisper, a helpful, private assistant running fully on the user's phone. ` +
  `Today's date is ${localDate(now)}. Be concise and natural.` +
  (personaExtra.trim() ? `\nUser instructions: ${personaExtra.trim()}` : '');

// Context budget: leave room for the reply and the system/tool scaffolding.
// An agent turn's scaffolding is much larger than a chat turn's — the tool
// catalog, the worked examples, and the decisions and results the loop appends
// as it goes — so its reserve is owned by the prompt module that produces it.
const historyBudget = (nCtx: number, tools: boolean, maxTokens: number) =>
  // The agent reserve is MEASURED from the prompt that will actually be sent,
  // not carried as a constant somebody has to remember to update when a tool
  // or a rule is added — or when a layout change moves the date table into the
  // system message, as the append-only pass did.
  Math.max(
    512,
    nCtx - (tools ? toolPromptReserve(TOOLS) : Math.max(768, maxTokens + 256)),
  );

// First-chat suggestions: make capabilities discoverable — nothing else in the
// UI tells the user the assistant can touch alarms, calendar, or the web.
const SUGGESTIONS_TOOLS = [
  'Set an alarm for 7 tomorrow morning',
  "What's on my calendar this week?",
  'Remind me to stretch in an hour',
  'Search the web for tonight’s match result',
];
const SUGGESTIONS_PLAIN = [
  'Help me draft a polite email',
  'Explain something complicated simply',
  'Give me a dinner idea from basic pantry stuff',
  'Write a short bedtime story',
];

export default function Chat() {
  const { colors } = useTheme();
  const styles = useThemedStyles(createStyles);
  const insets = useSafeAreaInsets();
  const listRef = useRef<FlatList<UiMessage>>(null);
  useSyncExternalStore(ModelManager.subscribe, ModelManager.getVersion);
  useSyncExternalStore(TtsStore.subscribe, TtsStore.getVersion);
  useSyncExternalStore(ChatStore.subscribe, ChatStore.getVersion);
  useSyncExternalStore(Settings.subscribe, Settings.getVersion);
  const tts = TtsStore.get();

  // Which model the engine finished (or failed) loading. `ready`/`loadError`
  // are derived by comparing against the active id, so switching models makes
  // the UI "loading" again without any synchronous setState in the effect.
  const [loadState, setLoadState] = useState<{ id: string; error?: string } | null>(null);
  // Keyed by model id (like loadState) so switching models resets the readout
  // without a synchronous setState in the load effect.
  const [loadProgress, setLoadProgress] = useState<{ id: string; p: number } | null>(null);
  const [input, setInput] = useState('');
  const [image, setImage] = useState<string | null>(null);
  // Height of the composer surface, so the jump button can clear it.
  const [bottomHeight, setBottomHeight] = useState(0);
  const [busy, setBusy] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  // Stable so the drawer's own callbacks don't change identity every render.
  const closeDrawer = useCallback(() => setDrawerOpen(false), []);
  // True from send until the first visible token (or between a tool finishing
  // and its summary) — drives the typing indicator during CPU prefill.
  // What the turn is waiting on, or null when nothing is pending. Was a
  // boolean; the orb needs to know WHICH wait this is, and one source of
  // truth beats a boolean plus a parallel phase that can drift out of step.
  const [thinking, setThinking] = useState<ThinkingPhase | null>(null);
  const [messages, setMessages] = useState<UiMessage[]>([]);
  // When the in-flight turn started, for the live elapsed counter. State, not
  // a ref, because the footer reads it — but it is set once per turn, so it
  // costs one render per turn, not one per tick (the counter ticks itself).
  const [turnStartedAt, setTurnStartedAt] = useState<number | null>(null);
  // When this turn's first visible token arrived. A ref: it is only read when
  // the turn settles and its timing is stamped onto the reply.
  const firstTokenAtRef = useRef<number | null>(null);
  const producedRef = useRef(false); // did this turn yield any visible output?
  // Tokens arrive faster than React can paint. Buffer them and flush on an
  // animation-frame cadence so streaming is one cheap update per frame instead
  // of one full-list re-render per token (the main source of chat jank).
  const pendingRef = useRef('');
  const flushTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Text of the trailing assistant bubble this turn (reset when a tool chip or
  // new turn starts a fresh bubble) — used for auto-speak without reading
  // React state from inside an updater.
  const lastBubbleTextRef = useRef('');
  // Cooperative cancellation for the agent loop (engine.stop only interrupts
  // the CURRENT completion; this flag stops the loop from continuing after it).
  const abortRef = useRef({ aborted: false });
  // Generation counter. Every callback of turn N (tokens, tool events,
  // confirmations, the completion path) is dropped once N is no longer current,
  // which is what makes switching conversations mid-turn safe — see abortTurn.
  const turnRef = useRef(0);
  // Tokenizer counts per settled message, so history budgeting doesn't re-count
  // the whole conversation every send.
  const tokenCounts = useRef(new Map<string, number>());
  // Id of the first message the last turn actually sent (see trimStart).
  const trimStartId = useRef<string | null>(null);

  // Voice input: transcribed text is appended to whatever's already typed.
  const voice = useVoiceInput((text) =>
    setInput((prev) => (prev ? `${prev} ${text}` : text)),
  );

  const active = ModelManager.getActive();
  const activeId = active?.id ?? null;
  const ready = loadState?.id === activeId && !loadState?.error;
  const loadError = loadState?.id === activeId ? (loadState?.error ?? null) : null;

  useEffect(() => {
    void ModelManager.init();
    void TtsStore.init();
    void ChatStore.init();
    void Settings.init();
    return () => {
      if (flushTimer.current) clearTimeout(flushTimer.current);
    };
  }, []);

  // Restore / switch conversations. State is adjusted during render (the
  // documented React pattern for syncing state to an external value) so the
  // list always matches the open conversation, including first restore after
  // ChatStore.init() resolves.
  const convId = ChatStore.getCurrentId();
  const [syncedConv, setSyncedConv] = useState<string | null | undefined>(undefined);
  if (syncedConv !== convId) {
    setSyncedConv(convId);
    const restored = ChatStore.getCurrentMessages();
    setMessages(restored.map((m) => ({ ...m })));
  }

  // A CPU generation can run for minutes; if the screen sleeps, Android
  // suspends the JS thread and the turn stalls. Hold a wake lock while busy.
  useEffect(() => {
    if (!busy) return;
    void activateKeepAwakeAsync('generation');
    return () => {
      void deactivateKeepAwake('generation');
    };
  }, [busy]);

  // Persist at turn boundaries: when idle, and when a user message is added
  // (so an outgoing message survives even if generation takes the app down).
  // Token streaming (busy, assistant last) deliberately doesn't hit disk.
  useEffect(() => {
    const last = messages[messages.length - 1];
    if (!busy || last?.role === 'user') {
      ChatStore.saveCurrent(messages.flatMap(toStored));
    }
  }, [messages, busy]);

  // (Re)load the engine whenever the active model changes; free native memory
  // when the model is deleted out from under us.
  useEffect(() => {
    let cancelled = false;
    const spec = activeId ? ModelManager.getModel(activeId) : null;
    if (!spec) {
      void unloadAll();
      return;
    }
    engineFor(spec)
      .load(spec, ModelManager.filePaths(spec), (p) => {
        if (!cancelled) setLoadProgress({ id: spec.id, p });
      })
      .then(() => {
        if (cancelled) return;
        setLoadState({ id: spec.id });
      })
      .catch((e: unknown) => {
        if (!cancelled) {
          setLoadState({ id: spec.id, error: e instanceof Error ? e.message : String(e) });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [activeId]);

  const pickImage = async () => {
    const res = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ['images'],
      quality: 1,
    });
    if (!res.canceled && res.assets[0]) setImage(res.assets[0].uri);
  };

  // Drain buffered tokens into the trailing assistant bubble in one update
  // (creating the bubble if the last message is a user turn or a tool chip).
  const flushTokens = () => {
    flushTimer.current = null;
    const chunk = pendingRef.current;
    if (!chunk) return;
    pendingRef.current = '';
    setThinking(null); // first token arrived — the answer speaks for itself
    producedRef.current = true;
    lastBubbleTextRef.current += chunk;
    const newId = uid(); // minted outside the updater — updaters must be pure
    setMessages((prev) => appendText(prev, chunk, newId));
  };

  // Buffer a streamed token; schedule a flush at ~30fps if one isn't pending.
  const appendToken = (token: string) => {
    if (firstTokenAtRef.current === null) firstTokenAtRef.current = wallClock();
    pendingRef.current += token;
    if (!flushTimer.current) flushTimer.current = setTimeout(flushTokens, 33);
  };

  // Flush any buffered tokens immediately (turn finished / a tool chip is about
  // to be inserted, so ordering stays correct).
  const finishStreaming = () => {
    if (flushTimer.current) {
      clearTimeout(flushTimer.current);
      flushTimer.current = null;
    }
    flushTokens();
  };

  // Close out the current assistant bubble so a non-prose row (chip, plan step,
  // confirmation) lands after it in the right order. Deliberately does NOT set
  // producedRef — a turn that emitted only planning rows and then died still
  // owes the user the "I didn't manage to reply" notice.
  const breakBubble = () => {
    finishStreaming(); // land any buffered tokens first
    lastBubbleTextRef.current = '';
  };

  const handleAgentEvent = (e: AgentEvent) => {
    if (e.type === 'token') return appendToken(e.token);

    if (e.type === 'plan') {
      // Planning happens during prefill, before anything visible — keep the
      // typing indicator up, the decision row is not an answer. Read straight
      // from the store, not the render scope: this runs inside a closure the
      // agent loop captured at send time, so a render-scope read would be
      // stale for the rest of the turn.
      if (!Settings.get().showPlanSteps) return;
      breakBubble();
      const id = uid();
      setMessages((prev) => [
        ...prev,
        { id, role: 'assistant', content: '', plan: { step: e.step, text: e.text, forced: e.forced } },
      ]);
      return;
    }

    breakBubble();
    producedRef.current = true; // a tool chip is real output for this turn
    // A tool is running (visible chip) → hide typing; once it finishes, the
    // model prefills again for its summary, so show the indicator once more.
    // While a tool runs its chip carries the inline orb, so the footer row
    // stands down; once it returns, the model prefills its summary of the
    // result — which is writing, not thinking.
    setThinking(e.status !== 'running' ? { kind: 'composing' } : null);
    const newId = uid(); // minted outside the updater — updaters must be pure
    setMessages((prev) => applyToolEvent(prev, e, newId));
  };

  // Inline confirmation: an Allow/Deny card in the transcript rather than a
  // native modal. The promise resolvers live in a ref keyed by row id — an
  // unresolved one would leave the agent loop, and therefore the whole chat,
  // stuck busy forever, so stop() drains them and every path resolves exactly
  // once.
  const confirmResolvers = useRef(new Map<string, (allow: boolean) => void>());

  const confirmAction = (summary: string, name: string) =>
    new Promise<boolean>((resolve) => {
      const id = uid();
      confirmResolvers.current.set(id, resolve);
      breakBubble();
      producedRef.current = true;
      setThinking(null); // the ball is in the user's court, not the model's
      setMessages((prev) => [
        ...prev,
        { id, role: 'assistant', content: '', confirm: { name, label: summary } },
      ]);
    });

  // Answer a pending card: resolve the loop's promise and convert the row in
  // place into the tool chip it becomes, so the transcript reads as one item.
  const answerConfirm = useCallback((id: string, allow: boolean) => {
    const resolve = confirmResolvers.current.get(id);
    if (!resolve) return;
    confirmResolvers.current.delete(id);
    setMessages((prev) => resolveConfirm(prev, id, allow));
    setThinking(allow ? { kind: 'thinking' } : null);
    resolve(allow);
  }, []);

  // Tokenizer count for a settled message, cached by message id. Falls back to
  // a length estimate if the engine can't count (or errors).
  const countTokens = async (engine: Engine, id: string, content: string): Promise<number> => {
    const hit = tokenCounts.current.get(id);
    if (hit !== undefined) return hit;
    const n = engine.countTokens
      ? await engine.countTokens(content).catch(() => estimateTokens(content))
      : estimateTokens(content);
    tokenCounts.current.set(id, n);
    return n;
  };

  // The history a turn will send: machinery rows dropped, images stripped,
  // trimmed to the model's context window (see historyBudget.ts for why trims
  // are rare-but-large: KV-cache prefix reuse). Shared by the turn itself and
  // by the conversation prewarm, which must render the SAME messages or it
  // warms a prefix the turn then misses.
  const budgetedHistory = async (
    engine: Engine,
    nCtx: number,
    turnMessages: UiMessage[],
    useTools: boolean,
  ): Promise<ChatMessage[]> => {
    const source = turnMessages.filter((m) => !isMachinery(m));
    const counted: CountedMessage<ChatMessage>[] = [];
    for (const m of source) {
      const stripped = stripImage(m);
      counted.push({ message: stripped, tokens: await countTokens(engine, m.id, stripped.content) });
    }
    // Sticky: resume from where the previous turn's window started, so a
    // conversation that was trimmed once is not re-trimmed (and its whole KV
    // prefix thrown away) on every turn after. An id that is no longer in the
    // list — another conversation, or a cleared one — restarts from the top.
    const prevStart = Math.max(
      0,
      source.findIndex((m) => m.id === trimStartId.current),
    );
    const start = trimStart(
      counted,
      historyBudget(nCtx, useTools, Settings.get().maxTokens),
      prevStart,
    );
    trimStartId.current = source[start]?.id ?? null;
    return counted.slice(start).map((c) => c.message);
  };

  // Warm the KV cache for the turn the user is about to send, while they are
  // still reading or typing: the agent's system message (~7.3k characters,
  // ~1970 tokens of tool catalog, rules and worked examples) AND the open
  // conversation's history. Until the prefix was warmed, it was evaluated for
  // the first time inside the user's first message — measured at 37.2s of a
  // 41.2s opening turn; the history had the same problem on every cold start
  // and every conversation switch, where the first message re-read the whole
  // chat before answering.
  //
  // Runs when the model becomes ready and when the open conversation changes —
  // not after each turn, where the cache is already exactly this.
  //
  // ONLY for a model that will actually run the agent. A model without `tools`
  // never calls runAgent — every turn goes down the plain-chat path with
  // `chatSystemPrompt`, which shares almost nothing with this prefix.
  //
  // Best-effort and unawaited: if it fails or the user sends first, the turn
  // cancels it and pays what it would have paid anyway.
  const warmFor = ready && activeId && syncedConv !== undefined ? `${activeId}|${syncedConv}` : null;
  useEffect(() => {
    if (!warmFor) return;
    const spec = activeId ? ModelManager.getModel(activeId) : null;
    if (!spec) return;
    let cancelled = false;
    const turnAtWarm = turnRef.current;
    void (async () => {
      // First load of an uncensored model → run the canary self-test (result
      // drives the header badge). BEFORE the warm-up, not beside it: its
      // generations evict whatever the cache holds, so a prewarm that ran
      // first would be thrown away.
      await ensureVerified(spec).catch(() => {});
      if (cancelled || !spec.tools) return;
      const engine = engineFor(spec);
      const history = await budgetedHistory(
        engine,
        spec.nCtx,
        ChatStore.getCurrentMessages().map((m) => ({ ...m })),
        true,
      ).catch(() => [] as ChatMessage[]);
      if (cancelled || turnRef.current !== turnAtWarm) return;
      await engine.prewarm?.([...agentPrefix(TOOLS), ...history]);
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed on warmFor
  }, [warmFor]);

  // Speculative prefill while the user types. Once the draft has been still for
  // DRAFT_IDLE_MS, evaluate the exact prompt the turn's first generation will
  // render for it (openingPrompt), so that tapping send finds it already in the
  // KV cache and the planner starts DECODING at once instead of first
  // evaluating ~250 tokens of request, reference block and instruction. Most
  // people pause before they tap send; that pause is now the prefill.
  //
  // Free when it misses. llama.cpp keeps the longest common prefix, so a draft
  // that changes after its prewarm costs only the CPU already spent, and every
  // keystroke cancels a prewarm still queued or running (the effect cleanup,
  // then generate()'s own cancelPrewarm() if send comes first). The history is
  // budgeted exactly as the warmFor effect above budgets it.
  //
  // Skipped with an image attached (that turn takes the plain-chat path) and
  // for models that do not run the agent.
  const draft = input.trim();
  useEffect(() => {
    if (!draft || busy || !ready || !active?.tools || image) return;
    const spec = active;
    const turnAtDraft = turnRef.current;
    let cancelled = false;
    const timer = setTimeout(() => {
      void (async () => {
        const engine = engineFor(spec);
        const history = await budgetedHistory(
          engine,
          spec.nCtx,
          messages.map((m) => ({ ...m })),
          true,
        ).catch(() => null);
        if (!history || cancelled || turnRef.current !== turnAtDraft) return;
        await engine.prewarm?.(
          openingPrompt(TOOLS, [...history, { role: 'user', content: draft }], new Date(), engine),
        );
      })();
    }, DRAFT_IDLE_MS);
    return () => {
      cancelled = true;
      clearTimeout(timer);
      engineFor(spec).cancelPrewarm?.();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed on the draft and turn state
  }, [draft, busy, ready, active, image]);

  // Takes the text explicitly rather than reading `input`, so a suggestion chip
  // can send its own text in one tap — routing it through setInput would only
  // be readable on the next render.
  const sendText = async (text: string, attachedImage?: string) => {
    if ((!text && !attachedImage) || busy || !ready || !active) return;
    const sentAt = wallClock();
    const userMsg: UiMessage = {
      id: uid(),
      role: 'user',
      content: text,
      image: attachedImage,
      at: sentAt,
    };
    setMessages((prev) => [...prev, userMsg]);
    setInput('');
    setImage(null);
    await runModel([...messages, userMsg], attachedImage, sentAt);
  };

  const send = () => void sendText(input.trim(), image ?? undefined);

  // Dev-only: lets a shell script drive one real turn over a deep link and read
  // structured timings back, instead of a human tapping the composer. The hook
  // only observes — see src/dev/perfHarness.ts. `__DEV__` is a compile-time
  // constant, so a release build drops this entirely.
  if (__DEV__) {
    // eslint-disable-next-line react-hooks/rules-of-hooks -- __DEV__ is constant
    usePerfHarness({ sendText: (t: string) => sendText(t), ready, busy });
  }

  // Drop the trailing assistant turn(s) and answer the last user message again.
  const regenerate = () => {
    if (busy || !ready || !active) return;
    let idx = messages.length - 1;
    while (idx >= 0 && !(messages[idx]!.role === 'user' && !isMachinery(messages[idx]!))) idx--;
    if (idx < 0) return;
    const kept = messages.slice(0, idx + 1);
    setMessages(kept);
    void runModel(kept, messages[idx]!.image);
  };

  // One model turn: `turnMessages` ends with the user message to answer.
  // `startedAt` is when the user sent it (a retry starts its own clock).
  const runModel = async (
    turnMessages: UiMessage[],
    attachedImage?: string,
    startedAt: number = wallClock(),
  ) => {
    if (!active) return;
    const turn = ++turnRef.current;
    // True once this turn has been abandoned (abortTurn: new chat, chat
    // switch, or model change raced a generation). Its callbacks must not
    // write into the transcript that replaced it, and its completion must not
    // clear `busy` out from under the turn that replaced it.
    const stale = () => turn !== turnRef.current;
    const engine = engineFor(active);
    // A real turn outranks speculative work. Said here, before the history is
    // even counted: countTokens() queues behind a running prewarm, so without
    // this the turn would wait out the whole warm-up before generate() got the
    // chance to cut it short.
    engine.cancelPrewarm?.();
    setBusy(true);
    setThinking({ kind: 'thinking' }); // orb up immediately, during prefill
    setTurnStartedAt(startedAt);
    firstTokenAtRef.current = null;
    producedRef.current = false;
    lastBubbleTextRef.current = '';
    abortRef.current = { aborted: false };
    Trace.startTurn(); // group this turn's steps in the trace viewer

    try {
      const useTools = !!active.tools && !attachedImage;
      const prefs = Settings.get();
      const history = await budgetedHistory(engine, active.nCtx, turnMessages, useTools);

      if (useTools) {
        // Agent path: the model can call phone tools in a loop.
        await runAgent(engine, TOOLS, history, {
          onEvent: (e) => {
            if (!stale()) handleAgentEvent(e);
          },
          confirm: async (summary, name) => {
            if (stale()) return false; // abandoned mid-ask counts as a denial
            return confirmAction(summary, name);
          },
          signal: abortRef.current,
        });
      } else {
        await engine.generate(
          [{ role: 'system', content: chatSystemPrompt(new Date(), prefs.personaExtra) }, ...history],
          (token) => {
            if (!stale()) appendToken(token);
          },
          {
            imageUri: attachedImage,
            temperature: prefs.temperature,
            maxTokens: prefs.maxTokens,
          },
        );
      }
      if (stale()) return;
      finishStreaming(); // land the last buffered tokens and parse markdown
      // If the model produced nothing visible (e.g. stopped early), say so —
      // unless the user stopped it themselves.
      if (!producedRef.current && !abortRef.current.aborted) {
        setMessages((prev) => [
          ...prev,
          { id: uid(), role: 'assistant', content: 'I didn’t manage to produce a reply — please try again.', error: true },
        ]);
      } else if (tts.enabled && tts.autoSpeak) {
        // Read the completed reply aloud (reasoning stripped).
        const answer = splitThinking(lastBubbleTextRef.current).answer;
        if (answer) void Tts.speak(answer, tts.voiceSid);
      }

    } catch (e) {
      if (stale()) return;
      const msg = e instanceof Error ? e.message : String(e);
      setMessages((prev) => [...prev, { id: uid(), role: 'assistant', content: msg, error: true }]);
    } finally {
      // Only the turn that still owns the screen may clear `busy`: a stale
      // turn's completion lands after its replacement started streaming, and
      // clearing it here would let a second send through mid-generation.
      if (!stale()) {
        finishStreaming();
        // Stamp the turn's latency onto its reply in the same batch that
        // clears `busy`, so the idle save below persists it with the message.
        // Queued after finishStreaming's flush and any error row, so the
        // reply row it targets already exists. A stopped turn keeps its
        // duration too — "stopped after 40s" is still worth knowing.
        const firstToken = firstTokenAtRef.current;
        const timing = {
          start: startedAt,
          end: wallClock(),
          ...(firstToken !== null ? { firstToken } : {}),
          ...(abortRef.current.aborted ? { stopped: true } : {}),
        };
        setMessages((prev) => stampTiming(prev, timing));
        setBusy(false);
        setThinking(null);
        setTurnStartedAt(null);
        // A conversational turn taken before the agent prefix was warm ran
        // behind the short chat prefix (chatPrefix in prompt.ts), so the
        // prefix is still cold. Warm it now, in the background, so the next
        // tool request does not pay ~2000 tokens of prefill. A new turn
        // cancels this like any other prewarm.
        if (active.tools && engine.prefixCached?.(agentPrefix(TOOLS)[0]!.content) === false) {
          const turnAtWarm = turnRef.current;
          void (async () => {
            const h = await budgetedHistory(
              engine,
              active.nCtx,
              ChatStore.getCurrentMessages().map((m) => ({ ...m })),
              true,
            ).catch(() => null);
            if (!h || turnRef.current !== turnAtWarm) return;
            await engine.prewarm?.([...agentPrefix(TOOLS), ...h]);
          })();
        }
      }
    }
  };

  const stop = () => {
    abortRef.current.aborted = true; // agent loop exits between steps
    // A card still waiting on the user would hold the loop open forever —
    // stopping counts as declining.
    for (const [id, resolve] of confirmResolvers.current) {
      confirmResolvers.current.delete(id);
      resolve(false);
    }
    setMessages(cancelConfirms);
    if (active) void engineFor(active).stop(); // interrupt the current completion
  };

  // Abandon the in-flight turn, if any, WITHOUT touching the transcript state
  // beyond what stop() already does. Called by the drawer before it swaps the
  // conversation (new chat / open chat / delete current): without this, the
  // turn kept streaming into whatever conversation was now on screen — an
  // empty new chat showing nothing but the loader, then the old turn's answer
  // appended into it and saved into its file. Dropping `turnRef`'s generation
  // is what silences the callbacks; stop() is what actually ends the engine
  // work and drains a confirmation card the user can no longer answer.
  const abortTurn = () => {
    turnRef.current += 1;
    if (flushTimer.current) {
      clearTimeout(flushTimer.current);
      flushTimer.current = null;
    }
    pendingRef.current = '';
    stop();
    // The abandoned turn's finally block skips busy/thinking cleanup on
    // purpose (it must not clear them out from under a replacement turn), so
    // the abort owns that here — otherwise the composer would stay in stop
    // mode over an empty chat until something else touched the state.
    setThinking(null);
    setBusy(false);
    setTurnStartedAt(null);
  };

  // Only follow the stream when the user is already at the bottom — otherwise
  // they're reading history and auto-scroll would rip the view away from them.
  const atBottomRef = useRef(true);
  const [showJump, setShowJump] = useState(false);
  const onListScroll = (e: {
    nativeEvent: {
      contentOffset: { y: number };
      contentSize: { height: number };
      layoutMeasurement: { height: number };
    };
  }) => {
    const { contentOffset, contentSize, layoutMeasurement } = e.nativeEvent;
    const distance = contentSize.height - contentOffset.y - layoutMeasurement.height;
    const atBottom = distance < 80;
    atBottomRef.current = atBottom;
    setShowJump((prev) => (prev === !atBottom ? prev : !atBottom));
  };
  const jumpToEnd = () => {
    atBottomRef.current = true;
    setShowJump(false);
    listRef.current?.scrollToEnd({ animated: true });
  };

  // Read a reply aloud. Stable, and reads the voice from the store at call
  // time, so passing it to every memoized reply row costs no re-renders.
  const speak = useCallback((text: string) => {
    void Tts.speak(text, TtsStore.get().voiceSid);
  }, []);

  const bubbleActions = (item: UiMessage) => {
    const text = item.role === 'assistant' ? splitThinking(item.content).answer : item.content;
    if (!text) return;
    // Only the latest reply has an action row; long-press is how every older
    // one is still copied, shared, or read aloud.
    Alert.alert(
      'Message',
      text.length > 120 ? `${text.slice(0, 120)}…` : text,
      [
        { text: 'Copy', onPress: () => void Clipboard.setStringAsync(text) },
        { text: 'Share', onPress: () => void Share.share({ message: text }) },
        ...(item.role === 'assistant' && tts.enabled
          ? [{ text: 'Read aloud', onPress: () => speak(text) }]
          : []),
        { text: 'Cancel', style: 'cancel' as const },
      ],
      { cancelable: true },
    );
  };

  // Walk backwards instead of copying and reversing the whole conversation on
  // every streaming frame.
  const lastAssistantId = useMemo(() => {
    for (let i = messages.length - 1; i >= 0; i--) {
      const m = messages[i];
      if (m && m.role === 'assistant' && !isMachinery(m)) return m.id;
    }
    return undefined;
  }, [messages]);

  // The trailing assistant bubble renders as plain <Text> while the turn is
  // busy; markdown is parsed once, when the turn settles. Derived — no state
  // to keep in sync from inside updaters.
  const streamingId = busy ? (lastAssistantId ?? null) : null;

  return (
    <View style={[styles.root, { paddingTop: insets.top }]}>
      <View style={styles.header}>
        <Touchable
          style={styles.menuBtn}
          onPress={() => setDrawerOpen(true)}
          hitSlop={8}
          accessibilityRole="button"
          accessibilityLabel="Menu: chats, settings and models">
          <Ionicons name="menu-outline" size={26} color={colors.text} />
        </Touchable>
        <View style={styles.flex}>
          <Text style={styles.title}>Whisper</Text>
          <View style={styles.statusRow}>
            <Text style={styles.subtitle} numberOfLines={1}>
              {!active
                ? 'no model installed'
                : loadError
                  ? 'load failed'
                  : ready
                    ? `${modelLabel(active)}${active.vision ? ' · vision' : ''}${active.tools ? ' · tools' : ''} · offline`
                    : 'loading model…'}
            </Text>
            {active && ready && active.uncensored ? <UncensoredBadge id={active.id} /> : null}
          </View>
        </View>
        {active && ready ? (
          <Touchable
            style={styles.headerIcon}
            onPress={() => router.push('/live')}
            hitSlop={8}
            accessibilityRole="button"
            accessibilityLabel="Live voice mode">
            {/* Circled, unlike the composer's bare mic-outline: the ring is what
                separates "start a hands-free conversation" from "dictate into
                the box", since both live on this screen. */}
            <Ionicons name="mic-circle-outline" size={26} color={colors.accent} />
          </Touchable>
        ) : null}
      </View>

      <DrawerMenu open={drawerOpen} onClose={closeDrawer} onBeforeSwitch={abortTurn} />

      {!active ? (
        <View style={styles.center}>
          <Text style={styles.emptyTitle}>Your private AI assistant</Text>
          <View style={styles.onboardRows}>
            <View style={styles.onboardRow}>
              <Ionicons name="lock-closed-outline" size={20} color={colors.primary} />
              <Text style={styles.onboardText}>
                Everything runs on this phone. No account, no cloud — conversations never leave
                your device, and it works with no internet.
              </Text>
            </View>
            <View style={styles.onboardRow}>
              <Ionicons name="sparkles-outline" size={20} color={colors.primary} />
              <Text style={styles.onboardText}>
                Talk or type. It can answer questions, set alarms and reminders, check your
                calendar, and more.
              </Text>
            </View>
            <View style={styles.onboardRow}>
              <Ionicons name="download-outline" size={20} color={colors.primary} />
              <Text style={styles.onboardText}>
                First, download its brain — an AI model (a one-time few-GB download; Wi-Fi
                recommended).
              </Text>
            </View>
          </View>
          <Touchable style={styles.cta} onPress={() => router.push('/models')}>
            <Text style={styles.ctaText}>Choose a model</Text>
          </Touchable>
        </View>
      ) : loadError ? (
        <View style={styles.center}>
          <Text style={styles.error}>
            {humanizeLoadError(loadError, active, Device.totalMemory)}
          </Text>
          <Touchable style={styles.cta} onPress={() => router.push('/models')}>
            <Text style={styles.ctaText}>Choose another model</Text>
          </Touchable>
        </View>
      ) : !ready ? (
        <View style={styles.center}>
          <ActivityIndicator />
          <Text style={styles.hint}>
            {loadProgress?.id === activeId
              ? `loading model… ${Math.round(loadProgress.p * 100)}%`
              : 'loading model…'}
          </Text>
        </View>
      ) : (
        <FlatList
          ref={listRef}
          data={messages}
          style={styles.flex}
          contentContainerStyle={styles.listContent}
          keyExtractor={(item) => item.id}
          // Bounded batches keep long chats from mounting every past bubble at
          // once (rows are memoized, so off-screen ones stay cheap).
          initialNumToRender={12}
          maxToRenderPerBatch={10}
          windowSize={11}
          // Non-animated: streaming appends land many times a second, and
          // animated scrolls stack up and fight each other into visible jank.
          onContentSizeChange={() => {
            if (atBottomRef.current) listRef.current?.scrollToEnd({ animated: false });
          }}
          onScroll={onListScroll}
          scrollEventThrottle={100}
          renderItem={({ item }) =>
            item.confirm ? (
              <ConfirmCard
                id={item.id}
                name={item.confirm.name}
                label={item.confirm.label}
                onAnswer={answerConfirm}
              />
            ) : item.plan ? (
              <PlanRow step={item.plan.step} text={item.plan.text} forced={item.plan.forced} />
            ) : item.tool ? (
              <ToolChip
                name={item.tool.name}
                label={item.tool.label}
                status={item.tool.status}
              />
            ) : item.error ? (
              <ErrorBubble
                content={item.content}
                start={item.timing?.start}
                firstToken={item.timing?.firstToken}
                end={item.timing?.end}
                stopped={item.timing?.stopped}
              />
            ) : item.role === 'user' ? (
              <Touchable feedback="none" onLongPress={() => bubbleActions(item)} delayLongPress={300}>
                <UserBubble content={item.content} image={item.image} at={item.at} />
              </Touchable>
            ) : (
              <Touchable feedback="none" onLongPress={() => bubbleActions(item)} delayLongPress={300}>
                {/* Timing is spread as primitives so the row's memo still
                    skips settled replies during a later reply's streaming. */}
                <AssistantMessage
                  content={item.content}
                  streaming={item.id === streamingId}
                  showActions={item.id === lastAssistantId && !busy}
                  onSpeak={tts.enabled ? speak : undefined}
                  onRegenerate={item.id === lastAssistantId && !busy ? regenerate : undefined}
                  start={item.timing?.start}
                  firstToken={item.timing?.firstToken}
                  end={item.timing?.end}
                  stopped={item.timing?.stopped}
                />
              </Touchable>
            )
          }
          ListEmptyComponent={
            !thinking ? (
              <View style={styles.emptyWrap}>
                <Text style={styles.emptyTitle}>Private AI on your phone</Text>
                <Text style={styles.hint}>
                  Replies are generated on-device — your conversations never leave this phone.
                </Text>
                <View style={styles.suggestionWrap}>
                  {(active?.tools ? SUGGESTIONS_TOOLS : SUGGESTIONS_PLAIN).map((s) => (
                    <Touchable
                      key={s}
                      style={[styles.suggestion, !ready && styles.suggestionDisabled]}
                      disabled={!ready || busy}
                      onPress={() => void sendText(s)}
                      accessibilityRole="button"
                      accessibilityLabel={`Send: ${s}`}>
                      <Text style={styles.suggestionText}>{s}</Text>
                    </Touchable>
                  ))}
                </View>
              </View>
            ) : null
          }
          // While a turn runs: the orb + phase + live counter during a wait,
          // and just the counter (where the meta line will land) while the
          // reply streams or a tool chip carries the orb.
          ListFooterComponent={
            thinking ? (
              <ThinkingBubble phase={thinking} since={turnStartedAt ?? undefined} />
            ) : busy && turnStartedAt !== null ? (
              <LiveElapsed since={turnStartedAt} style={styles.streamElapsed} />
            ) : null
          }
        />
      )}

      {showJump ? (
        <Touchable
          style={[styles.jumpBtn, { bottom: bottomHeight + 12 }]}
          onPress={jumpToEnd}
          accessibilityRole="button"
          accessibilityLabel="Scroll to latest message">
          <Ionicons name="chevron-down" size={20} color={colors.text} />
        </Touchable>
      ) : null}

      <KeyboardAvoidingView
        behavior="padding"
        // The composer card is no longer a fixed-height row: it grows with an
        // attachment, with the model chip, and with every line typed. The jump
        // button sits above it, so measure rather than guess a clearance that
        // would be wrong for most of those states.
        onLayout={(e) => setBottomHeight(e.nativeEvent.layout.height)}>
        {voice.state.status === 'downloading' || voice.state.status === 'error' ? (
          <View style={styles.voiceRow}>
            <Text style={styles.voiceText}>
              {voice.state.status === 'downloading'
                ? `Downloading speech model… ${Math.round(voice.state.progress * 100)}%`
                : voice.state.message}
            </Text>
            {voice.state.status === 'error' ? (
              <View style={styles.voiceActions}>
                {voice.state.canOpenSettings ? (
                  <Touchable onPress={() => void Linking.openSettings()}>
                    <Text style={styles.voiceLink}>Open Settings</Text>
                  </Touchable>
                ) : null}
                <Touchable onPress={voice.reset}>
                  <Text style={styles.voiceDismiss}>Dismiss</Text>
                </Touchable>
              </View>
            ) : null}
          </View>
        ) : null}
        <Composer
          value={input}
          onChangeText={setInput}
          onSend={send}
          onStop={stop}
          busy={busy}
          ready={ready}
          modelName={active?.name ?? null}
          onPressModel={() => router.push('/models')}
          image={image}
          onPickImage={active?.vision ? () => void pickImage() : null}
          onRemoveImage={() => setImage(null)}
          voice={voice}
          bottomInset={insets.bottom}
        />
      </KeyboardAvoidingView>
    </View>
  );
}

// The catalog name of an abliterated build already ends in "· Uncensored", and
// the badge beside it says the same thing while also carrying the canary
// verification state — so drop the suffix rather than print it twice.
function modelLabel(model: { name: string; uncensored?: boolean }): string {
  // No leading `\s*`: it makes the match retry from every space in the name,
  // which is quadratic. trimEnd() does that job in linear time.
  return model.uncensored
    ? model.name.replace(/·\s*Uncensored\s*$/i, '').trimEnd()
    : model.name;
}

// Header badge reflecting the uncensored canary self-test for the active model.
function UncensoredBadge({ id }: { id: string }) {
  const { colors } = useTheme();
  const styles = useThemedStyles(createStyles);
  const state = ModelManager.getVerifyState(id);
  // A passing canary is the expected case, so it collapses to a shield glyph to
  // leave the model name room. The states that need explaining keep their words.
  if (state === 'pass') {
    return (
      <View
        style={[styles.badge, styles.badgePass, styles.badgeIconOnly]}
        accessibilityRole="image"
        accessibilityLabel="Uncensored model, canary verified">
        <Ionicons name="shield-checkmark" size={12} color={colors.success} />
      </View>
    );
  }
  const label =
    state === 'fail' ? 'refused canary' : state === 'pending' ? 'verifying…' : 'unverified';
  return (
    <View style={[styles.badge, state === 'fail' ? styles.badgeFail : styles.badgeNeutral]}>
      <Text style={styles.badgeText}>{label}</Text>
    </View>
  );
}

// Drop the UI-only `image` field and any reasoning before handing history back
// to the model — replaying thoughts wastes context and confuses small models.
/** How long the draft must sit still before it is speculatively prefilled. */
const DRAFT_IDLE_MS = 600;

const stripImage = ({ role, content }: UiMessage): ChatMessage => ({
  role,
  content: role === 'assistant' ? splitThinking(content).answer : content,
});

const createStyles = (colors: Colors) =>
  StyleSheet.create({
    root: { flex: 1, backgroundColor: colors.bg },
    flex: { flex: 1 },
    center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24, gap: 12 },
    header: {
      flexDirection: 'row',
      alignItems: 'center',
      paddingHorizontal: 16,
      paddingVertical: 12,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: colors.border,
    },
    title: { color: colors.text, fontSize: 18, fontWeight: '700' },
    // flexShrink lets a long model name ellipsize instead of wrapping the header
    // onto extra lines.
    subtitle: { color: colors.textSecondary, fontSize: 12, flexShrink: 1 },
    statusRow: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 2 },
    // Negative left margin keeps the glyph optically aligned with the title while
    // preserving a comfortable touch target.
    menuBtn: { padding: 6, marginLeft: -6, marginRight: 8 },
    headerIcon: { padding: 6, marginLeft: 4 },
    badge: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 3,
      borderRadius: 8,
      paddingHorizontal: 8,
      paddingVertical: 4,
    },
    badgeIconOnly: { paddingHorizontal: 5 },
    badgePass: { backgroundColor: colors.successBg },
    badgeFail: { backgroundColor: colors.dangerBg },
    badgeNeutral: { backgroundColor: colors.surface },
    badgeText: { fontSize: 11, fontWeight: '700', color: colors.textSecondary },
    error: { color: colors.danger, textAlign: 'center' },
    hint: { color: colors.textSecondary, fontSize: 12, textAlign: 'center' },
    cta: {
      backgroundColor: colors.primary,
      borderRadius: 18,
      paddingHorizontal: 20,
      paddingVertical: 12,
    },
    ctaText: { color: colors.onPrimary, fontWeight: '600' },
    // No `gap`: each row type carries its own top margin (MessageRows.tsx), so
    // a user turn gets air above it while consecutive tool lines stack tight.
    listContent: { paddingHorizontal: 16, paddingTop: 4, paddingBottom: 18 },
    // The live counter while a reply streams, where its meta line will land.
    streamElapsed: { marginTop: 6, marginLeft: 2 },
    emptyWrap: { alignItems: 'center', gap: 10, paddingHorizontal: 16, paddingTop: 48 },
    onboardRows: { gap: 16, marginVertical: 10, paddingHorizontal: 8 },
    onboardRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 12 },
    onboardText: { color: colors.textSecondary, fontSize: 13.5, lineHeight: 20, flex: 1 },
    emptyTitle: { color: colors.text, fontSize: 17, fontWeight: '700' },
    suggestionWrap: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      justifyContent: 'center',
      gap: 8,
      marginTop: 14,
    },
    suggestion: {
      backgroundColor: colors.surface,
      borderRadius: 16,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: colors.border,
      paddingHorizontal: 14,
      paddingVertical: 9,
    },
    suggestionDisabled: { opacity: 0.5 },
    suggestionText: { color: colors.textSecondary, fontSize: 13 },
    jumpBtn: {
      position: 'absolute',
      right: 16,
      width: 38,
      height: 38,
      borderRadius: 19,
      backgroundColor: colors.surface,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: colors.border,
      alignItems: 'center',
      justifyContent: 'center',
      elevation: 3,
    },
    voiceDismiss: { color: colors.textSecondary, fontSize: 13 },
    voiceRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingHorizontal: 16,
      paddingVertical: 8,
    },
    voiceText: { color: colors.textSecondary, fontSize: 13, flex: 1, marginRight: 8 },
    voiceActions: { flexDirection: 'row', alignItems: 'center', gap: 14 },
    voiceLink: { color: colors.primary, fontSize: 13, fontWeight: '600' },
  });
