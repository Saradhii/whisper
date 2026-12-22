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

import Composer from '@/src/chat/Composer';
import DrawerMenu from '@/src/chat/DrawerMenu';
import { LiveElapsed, ThinkingBubble } from '@/src/chat/ChatOrb';
import {
  AssistantMessage,
  ConfirmCard,
  ErrorBubble,
  ToolChip,
  UserBubble,
} from '@/src/chat/MessageRows';
import type { ThinkingPhase } from '@/src/chat/orbPhase';
import { atEnd, endKeeper, follows, scrollToEnd, type Scroll } from '@/src/chat/follow';
import type { Hooks } from '@/src/engine/assistant';
import * as Engine from '@/src/engine/runtime';
import { Touchable, useTheme, useThemedStyles, type Colors } from '@/src/theme';
import * as Tts from '@/src/voice/tts/TtsService';
import * as TtsStore from '@/src/voice/tts/TtsStore';
import { useVoiceInput } from '@/src/voice/useVoiceInput';
import { splitThinking } from '@/src/chat/thinking';
import * as ChatStore from '@/src/chat/store';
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
  toTurns,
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

// First-chat suggestions: make capabilities discoverable — nothing else in the
// UI tells the user the assistant can touch alarms, calendar, or the web.
const SUGGESTIONS = [
  'Set an alarm for 7 tomorrow morning',
  "What's on my calendar this week?",
  'Remind me to stretch in an hour',
  'Give me a dinner idea from basic pantry stuff',
];

export default function Chat() {
  const { colors } = useTheme();
  const styles = useThemedStyles(createStyles);
  const insets = useSafeAreaInsets();
  const listRef = useRef<FlatList<UiMessage>>(null);
  /** Keep the newest message in view? Not while the user reads further up. */
  const followRef = useRef(true);
  const scrollRef = useRef<Scroll | null>(null);
  const contentHeight = useRef(0);
  const viewHeight = useRef(0);
  const keeperRef = useRef<ReturnType<typeof endKeeper> | null>(null);
  useEffect(() => {
    const keeper = endKeeper(
      () => scrollToEnd(listRef.current, false),
      () => !followRef.current || atEnd(scrollRef.current, contentHeight.current, viewHeight.current),
    );
    keeperRef.current = keeper;
    return keeper.stop;
  }, []);
  useSyncExternalStore(ModelManager.subscribe, ModelManager.getVersion);
  useSyncExternalStore(TtsStore.subscribe, TtsStore.getVersion);
  useSyncExternalStore(ChatStore.subscribe, ChatStore.getVersion);
  useSyncExternalStore(Settings.subscribe, Settings.getVersion);
  const tts = TtsStore.get();

  const engine = useSyncExternalStore(Engine.subscribe, Engine.getStatus);

  const [input, setInput] = useState('');
  const [image, setImage] = useState<string | null>(null);
  // Height of the composer surface, so the jump button can clear it.
  const [bottomHeight, setBottomHeight] = useState(0);
  const [busy, setBusy] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  // Stable so the drawer's own callbacks don't change identity every render.
  const closeDrawer = useCallback(() => setDrawerOpen(false), []);
  // What the turn is waiting on, or null when nothing is pending: from send
  // until the first words, and between a tool finishing and what follows.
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
  // The user pressed stop on this turn.
  const stoppedRef = useRef(false);
  // The conversation this screen just created by saving its first message.
  const savedHere = useRef<string | null>(null);
  // Generation counter. Every callback of turn N (tokens, tool events,
  // confirmations, the completion path) is dropped once N is no longer current,
  // which is what makes switching conversations mid-turn safe — see abortTurn.
  const turnRef = useRef(0);
  // Voice input: transcribed text is appended to whatever's already typed.
  const voice = useVoiceInput((text) =>
    setInput((prev) => (prev ? `${prev} ${text}` : text)),
  );

  const active = ModelManager.getActive();
  const activeId = active?.id ?? null;
  const coming = active ? undefined : ModelManager.allModels().find((m) => ModelManager.getStatus(m.id).downloading);
  const mine = engine?.id === activeId ? engine : null;
  const ready = mine?.phase === 'ready';
  const loadError = mine?.phase === 'failed' ? mine.error : null;

  // Sending need not wait for the model: a message sent early is next in line.
  const canSend = !!active && !loadError;

  // The first load prepares the model for this phone's GPU and can take a while.
  const [slowLoad, setSlowLoad] = useState(false);
  const loading = !!active && !ready && !loadError;
  useEffect(() => {
    if (!loading) return;
    const timer = setTimeout(() => setSlowLoad(true), 6000);
    return () => {
      clearTimeout(timer);
      setSlowLoad(false);
    };
  }, [loading]);

  const [hadOldModels, setHadOldModels] = useState(false);
  useEffect(() => {
    void ModelManager.init()
      .then(ModelManager.oldFiles)
      .then((f) => setHadOldModels(f.models > 0))
      .catch(() => {});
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

  // The assistant follows. A new chat gets its id when its first message is
  // saved; that is the same conversation, not another one.
  useEffect(() => {
    const justSaved = convId !== null && convId === savedHere.current;
    savedHere.current = null; // coming back to it later is a switch like any other
    if (justSaved) return;
    Engine.openStoredChat();
    followRef.current = true; // a chat opens at its end
    scrollRef.current = null;
    scrollToEnd(listRef.current, false);
  }, [convId]);

  // Keep the screen on while a reply is being written.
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
      const isNew = ChatStore.getCurrentId() === null;
      ChatStore.saveCurrent(messages.flatMap(toStored));
      if (isNew) savedHere.current = ChatStore.getCurrentId();
    }
  }, [messages, busy]);

  // Load the active model; free its memory when it is deleted.
  useEffect(() => {
    const spec = activeId ? ModelManager.getModel(activeId) : null;
    if (spec) void Engine.ensureLoaded(spec);
    else if (Engine.getStatus()) void Engine.release().catch(() => {});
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

  // Close out the current assistant bubble so a non-prose row (chip,
  // confirmation) lands after it in the right order.
  const breakBubble = () => {
    finishStreaming(); // land any buffered tokens first
    lastBubbleTextRef.current = '';
  };

  const onTool: NonNullable<Hooks['onTool']> = (e) => {
    breakBubble();
    producedRef.current = true; // a tool chip is real output for this turn
    // While a tool runs its chip carries the inline orb, so the footer row
    // stands down; once it returns, what follows is writing, not thinking.
    setThinking(e.status !== 'running' ? { kind: 'composing' } : null);
    const newId = uid(); // minted outside the updater — updaters must be pure
    setMessages((prev) => applyToolEvent(prev, e, newId));
  };

  // Inline confirmation: an Allow/Deny card in the transcript rather than a
  // native modal. The promise resolvers live in a ref keyed by row id — an
  // unresolved one would leave the turn, and therefore the whole chat,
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

  // Takes the text explicitly rather than reading `input`, so a suggestion chip
  // can send its own text in one tap — routing it through setInput would only
  // be readable on the next render.
  const sendText = async (text: string, attachedImage?: string) => {
    if ((!text && !attachedImage) || busy || !canSend) return;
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
    await runModel(text, attachedImage, sentAt);
  };

  const send = () => void sendText(input.trim(), image ?? undefined);

  // Drop the trailing assistant turn(s) and answer the last user message again.
  const regenerate = () => {
    if (busy || !canSend) return;
    let idx = messages.length - 1;
    while (idx >= 0 && !(messages[idx]!.role === 'user' && !isMachinery(messages[idx]!))) idx--;
    if (idx < 0) return;
    const question = messages[idx]!;
    setMessages(messages.slice(0, idx + 1));
    // The model has to forget its last answer before it can give another.
    void Engine.assistant.openChat(toTurns(messages.slice(0, idx))).catch(() => {});
    void runModel(question.content, question.image);
  };

  // One turn. `startedAt` is when the user sent it (a retry starts its own clock).
  const runModel = async (text: string, attachedImage?: string, startedAt: number = wallClock()) => {
    const turn = ++turnRef.current;
    // True once this turn has been abandoned (abortTurn: new chat, chat
    // switch, or model change raced a generation). Its callbacks must not
    // write into the transcript that replaced it, and its completion must not
    // clear `busy` out from under the turn that replaced it.
    const stale = () => turn !== turnRef.current;
    setBusy(true);
    followAgain();
    setThinking({ kind: ready ? 'thinking' : 'loading' });
    setTurnStartedAt(startedAt);
    firstTokenAtRef.current = null;
    producedRef.current = false;
    lastBubbleTextRef.current = '';
    stoppedRef.current = false;

    try {
      const onText = (t: string) => {
        if (!stale()) appendToken(t);
      };
      if (attachedImage) {
        await Engine.look(text, attachedImage, { onText });
      } else {
        await Engine.ask(text, {
          onText,
          onIntent: (name) => {
            if (!stale()) setThinking({ kind: 'tool', name });
          },
          onTool: (e) => {
            if (!stale()) onTool(e);
          },
          confirm: async (label, name) => {
            if (stale()) return false; // abandoned mid-ask counts as a denial
            return confirmAction(label, name);
          },
        });
      }
      if (stale()) return;
      finishStreaming(); // land the last buffered tokens and parse markdown
      // If the model produced nothing visible (e.g. stopped early), say so —
      // unless the user stopped it themselves.
      if (!producedRef.current && !stoppedRef.current) {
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
          ...(stoppedRef.current ? { stopped: true } : {}),
        };
        setMessages((prev) => stampTiming(prev, timing));
        setBusy(false);
        setThinking(null);
        setTurnStartedAt(null);
      }
    }
  };

  const stop = () => {
    stoppedRef.current = true;
    // First, so that a declined card has nothing left to say.
    Engine.assistant.stop();
    // A card still waiting on the user would hold the turn open forever —
    // stopping counts as declining.
    for (const [id, resolve] of confirmResolvers.current) {
      confirmResolvers.current.delete(id);
      resolve(false);
    }
    setMessages(cancelConfirms);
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

  const [showJump, setShowJump] = useState(false);
  const onListScroll = (e: {
    nativeEvent: {
      contentOffset: { y: number };
      contentSize: { height: number };
      layoutMeasurement: { height: number };
    };
  }) => {
    const { contentOffset, contentSize, layoutMeasurement } = e.nativeEvent;
    const now = { y: contentOffset.y, content: contentSize.height, view: layoutMeasurement.height };
    followRef.current = follows(followRef.current, scrollRef.current, now);
    scrollRef.current = now;
    setShowJump(!followRef.current);
  };
  const toEnd = () => {
    if (followRef.current) keeperRef.current?.toEnd();
  };
  const followAgain = () => {
    followRef.current = true;
    setShowJump(false);
  };
  const jumpToEnd = () => {
    followAgain();
    scrollToEnd(listRef.current, true);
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
                ? coming ? 'model on its way' : 'no model installed'
                : loadError
                  ? 'load failed'
                  : ready
                    ? `${active.name} · on this phone`
                    : slowLoad
                      ? 'getting the model ready — slower the first time'
                      : 'getting the model ready…'}
            </Text>
          </View>
        </View>
        {canSend ? (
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
                {coming
                  ? `${coming.name} is on its way: ${Math.floor(ModelManager.getStatus(coming.id).progress * 100)} %. You can leave the app. A notification tells you when it is ready.`
                  : hadOldModels
                  ? 'This version has a new, much faster engine, and it needs a new model: one 2.3 GB download, best over Wi-Fi.'
                  : 'First it needs a model: one 2.3 GB download, best over Wi-Fi.'}
              </Text>
            </View>
          </View>
          <Touchable style={styles.cta} onPress={() => router.push('/models')}>
            <Text style={styles.ctaText}>{coming ? 'Show the download' : 'Choose a model'}</Text>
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
          onContentSizeChange={(_, height) => {
            contentHeight.current = height;
            toEnd();
          }}
          // The keyboard makes the list smaller: keep its end in view.
          onLayout={(e) => {
            viewHeight.current = e.nativeEvent.layout.height;
            toEnd();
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
                  {SUGGESTIONS.map((s) => (
                    <Touchable
                      key={s}
                      style={styles.suggestion}
                      disabled={busy}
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
          ready={canSend}
          modelName={active?.name ?? null}
          modelComing={!!coming}
          onPressModel={() => router.push('/models')}
          image={image}
          onPickImage={() => void pickImage()}
          onRemoveImage={() => setImage(null)}
          voice={voice}
          bottomInset={insets.bottom}
        />
      </KeyboardAvoidingView>
    </View>
  );
}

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
    onboardRows: { alignSelf: 'stretch', gap: 16, marginVertical: 10, paddingHorizontal: 8 },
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
