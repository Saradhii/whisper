// The transcript's row components: the user's bubble, the assistant's reply,
// tool chips, confirmation cards, plan steps and error rows.
//
// The look follows a texting app rather than a dashboard. The user's turns are
// a neutral bubble on the right; the assistant's replies are plain text on the
// page, full width, with no bubble at all — the reply is the content, and a
// second filled shape in a second colour is what made the old transcript read
// as two unrelated themes. Machinery (tool chips, plan steps) is quieter still:
// one muted line each, so a turn with three tool calls stacks into three short
// lines instead of three pills.
//
// Every row is memoized on primitive props, so while the trailing reply
// streams (a token flush every 33 ms) none of the settled rows re-render.
// Callbacks passed in must be stable for that to hold — see app/index.tsx.
import * as Clipboard from 'expo-clipboard';
import { type ComponentProps, memo, useEffect, useMemo, useRef, useState } from 'react';
import { Image, Platform, StyleSheet, Text, View } from 'react-native';
import Markdown from 'react-native-markdown-display';

import { Ionicons } from '@expo/vector-icons';

import { parseDecision } from '@/src/agent/grammar';
import { Touchable, useTheme, useThemedStyles, type Colors } from '@/src/theme';

import { ChatOrb, CHIP_ORB } from './ChatOrb';
import type { ToolStatus } from './rows';
import { splitThinking } from './thinking';
import { formatClock, replyMeta } from './timing';

// Per-tool glyph (bundled Ionicons — no download). Keyed by the tool name the
// agent loop reports, so "Read calendar" shows a calendar, "Set alarm" a clock,
// and so on. Anything unmapped falls back to a generic tool icon.
type IoniconName = ComponentProps<typeof Ionicons>['name'];
const TOOL_ICONS: Record<string, IoniconName> = {
  create_calendar_event: 'calendar-outline',
  list_calendar_events: 'calendar-outline',
  schedule_reminder: 'notifications-outline',
  set_alarm: 'alarm-outline',
  search_contacts: 'people-outline',
  dial_number: 'call-outline',
  compose_sms: 'chatbubble-ellipses-outline',
  compose_email: 'mail-outline',
  open_maps: 'map-outline',
  open_url: 'open-outline',
  web_search: 'search-outline',
  web_fetch: 'globe-outline',
  get_battery: 'battery-half-outline',
  read_clipboard: 'clipboard-outline',
  write_clipboard: 'clipboard-outline',
  set_brightness: 'sunny-outline',
  toggle_torch: 'flashlight-outline',
  get_location: 'location-outline',
  search_phone_media: 'images-outline',
};

/**
 * Tool activity, as one muted line: glyph + label.
 *
 * The glyph is the TOOL while things went fine and the STATUS when they did
 * not. A green check on every successful chip was the loudest colour in the
 * transcript for the least interesting outcome; success is the default and
 * needs no badge, while a failure or denial still swaps the glyph and adds a
 * word so it cannot be missed. A running tool shows the orb in the glyph's
 * slot, at the glyph's size, so the line keeps its height when it settles.
 */
export const ToolChip = memo(function ToolChip({
  name,
  label,
  status,
}: {
  name: string;
  label: string;
  status: ToolStatus;
}) {
  const { colors } = useTheme();
  const styles = useThemedStyles(createStyles);
  const failed = status === 'error';
  const denied = status === 'denied';
  const suffix = denied ? ' · denied' : failed ? ' · failed' : '';
  return (
    <View
      style={styles.toolChip}
      accessibilityLabel={`${label}${suffix || (status === 'running' ? ' · running' : ' · done')}`}>
      <View style={styles.toolGlyph}>
        {status === 'running' ? (
          <ChatOrb phase={{ kind: 'tool', name }} size={CHIP_ORB} />
        ) : (
          <Ionicons
            name={
              failed ? 'alert-circle-outline' : denied ? 'remove-circle-outline' : (TOOL_ICONS[name] ?? 'construct-outline')
            }
            size={15}
            color={failed ? colors.danger : colors.textFaint}
          />
        )}
      </View>
      <Text style={[styles.toolChipText, failed && styles.toolChipFailed]} numberOfLines={1}>
        {label}
        {suffix}
      </Text>
    </View>
  );
});

// Pending side-effecting action: Allow/Deny inline in the transcript instead of
// a native modal. A modal for "set an alarm" reads as an error dialog and rips
// the user out of the conversation; here the request stays in place, keeps the
// tool's own glyph for identification, and converts into its chip once answered.
export const ConfirmCard = memo(function ConfirmCard({
  id,
  name,
  label,
  onAnswer,
}: {
  id: string;
  name: string;
  label: string;
  onAnswer: (id: string, allow: boolean) => void;
}) {
  const { colors } = useTheme();
  const styles = useThemedStyles(createStyles);
  return (
    <View style={styles.confirmCard}>
      <View style={styles.confirmHead}>
        <Ionicons name={TOOL_ICONS[name] ?? 'construct-outline'} size={18} color={colors.primary} />
        <Text style={styles.confirmLabel}>{label}</Text>
      </View>
      <View style={styles.confirmActions}>
        <Touchable
          style={[styles.confirmBtn, styles.confirmDeny]}
          onPress={() => onAnswer(id, false)}
          accessibilityRole="button"
          accessibilityLabel={`Deny: ${label}`}>
          <Text style={styles.confirmDenyText}>Deny</Text>
        </Touchable>
        <Touchable
          style={[styles.confirmBtn, styles.confirmAllow]}
          onPress={() => onAnswer(id, true)}
          accessibilityRole="button"
          accessibilityLabel={`Allow: ${label}`}>
          <Text style={styles.confirmAllowText}>Allow</Text>
        </Touchable>
      </View>
    </View>
  );
});

// A single grammar-constrained planning decision, collapsed by default. This is
// the agent's reasoning made literal: the model's choice between calling a tool
// and answering is exactly one JSON object, so showing it is more honest (and
// far shorter) than free-text chain-of-thought.
export const PlanRow = memo(function PlanRow({
  step,
  text,
  forced,
}: {
  step: number;
  text: string;
  forced?: boolean;
}) {
  const { colors } = useTheme();
  const styles = useThemedStyles(createStyles);
  const [open, setOpen] = useState(false);
  // Summarize the decision so the collapsed row is still informative.
  const decision = parseDecision(text);
  const summary =
    decision.kind === 'tool'
      ? `call ${decision.name}`
      : decision.malformed
        ? 'unreadable decision'
        : 'answer directly';
  return (
    <View style={styles.planWrap}>
      <Touchable
        style={styles.planRow}
        onPress={() => setOpen((v) => !v)}
        hitSlop={6}
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        accessibilityLabel={`Planning step ${step + 1}: ${summary}`}>
        <Ionicons
          name={open ? 'chevron-down' : 'chevron-forward'}
          size={12}
          color={colors.textFaint}
        />
        <Text style={styles.planText}>
          {forced ? 'Retry · ' : `Step ${step + 1} · `}
          {summary}
        </Text>
      </Touchable>
      {open ? <Text style={styles.planJson}>{text}</Text> : null}
    </View>
  );
});

/** User turn: text and/or an attached image, with the time it was sent. */
export const UserBubble = memo(function UserBubble({
  content,
  image,
  at,
}: {
  content: string;
  image?: string;
  at?: number;
}) {
  const styles = useThemedStyles(createStyles);
  const clock = at !== undefined ? formatClock(at) : '';
  return (
    <View style={styles.userWrap}>
      <View style={styles.userBubble}>
        {image ? <Image source={{ uri: image }} style={styles.bubbleImage} /> : null}
        {content || !image ? <Text style={styles.userText}>{content || '…'}</Text> : null}
      </View>
      {clock ? <Text style={styles.userMeta}>{clock}</Text> : null}
    </View>
  );
});

/** Error row: no fill, just the danger ink — plus the turn's timing when it
 *  closed one, so a failure after two minutes says so. */
export const ErrorBubble = memo(function ErrorBubble({
  content,
  start,
  firstToken,
  end,
  stopped,
}: {
  content: string;
} & TimingProps) {
  const { colors } = useTheme();
  const styles = useThemedStyles(createStyles);
  const meta = replyMeta(end !== undefined ? { start, firstToken, end, stopped } : undefined);
  return (
    <View style={styles.reply}>
      <View style={styles.errorRow}>
        <Ionicons name="alert-circle-outline" size={16} color={colors.danger} style={styles.errorIcon} />
        <Text style={styles.errorText}>{content}</Text>
      </View>
      {meta ? <Text style={[styles.replyMeta, styles.errorMeta]}>{meta}</Text> : null}
    </View>
  );
});

/** The turn's timing, spread as primitives so memo's shallow compare works. */
type TimingProps = { start?: number; firstToken?: number; end?: number; stopped?: boolean };

/** One low-emphasis icon button in the action row: a 32px target, grown to the
 *  44px minimum by hitSlop rather than by padding that would space the row out. */
function ActionIcon({
  icon,
  label,
  onPress,
}: {
  icon: IoniconName;
  label: string;
  onPress: () => void;
}) {
  const { colors } = useTheme();
  const styles = useThemedStyles(createStyles);
  return (
    <Touchable
      style={styles.actionBtn}
      onPress={onPress}
      hitSlop={6}
      accessibilityRole="button"
      accessibilityLabel={label}>
      <Ionicons name={icon} size={17} color={colors.icon} />
    </Touchable>
  );
}

/** Copy with a brief checkmark, so the tap visibly did something. */
function CopyAction({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );
  return (
    <ActionIcon
      icon={copied ? 'checkmark' : 'copy-outline'}
      label={copied ? 'Copied' : 'Copy reply'}
      onPress={() => {
        void Clipboard.setStringAsync(text);
        setCopied(true);
        if (timer.current) clearTimeout(timer.current);
        timer.current = setTimeout(() => setCopied(false), 1500);
      }}
    />
  );
}

/**
 * Assistant reply: hidden reasoning behind a collapsible "Thoughts" toggle
 * (visible live while streaming), the answer as markdown straight on the page,
 * then a meta line with the reply's timing.
 *
 * The LATEST reply also gets an action row — copy, read aloud, retry — under
 * the text, never inside it: an icon sitting in the reply's own shape read as
 * part of the answer. Older replies keep only their timing; their copy/share/
 * read-aloud stays on long-press.
 *
 * While `streaming`, the answer is plain <Text> — markdown is parsed once, when
 * the turn settles, instead of re-parsing the whole growing string per frame.
 */
export const AssistantMessage = memo(function AssistantMessage({
  content,
  streaming,
  showActions,
  onSpeak,
  onRegenerate,
  start,
  firstToken,
  end,
  stopped,
}: {
  content: string;
  streaming: boolean;
  /** The latest reply, settled: draw copy / speak / retry under it. */
  showActions: boolean;
  /** Read a reply aloud; absent when TTS is off. Must be a stable callback. */
  onSpeak?: (text: string) => void;
  onRegenerate?: () => void;
} & TimingProps) {
  const { colors } = useTheme();
  const styles = useThemedStyles(createStyles);
  const markdownStyles = useThemedStyles(createMarkdownStyles);
  const [showThoughts, setShowThoughts] = useState(false);
  // splitThinking regex-scans and reallocates the ENTIRE reply, and this row
  // re-renders on every 33 ms token flush — so an N-char answer was rescanned
  // ~N/flush times over a turn, on the same JS thread that services the token
  // callback. Markdown was already deferred to settle for this exact reason;
  // this had been left running per frame.
  const { thinking, answer } = useMemo(() => splitThinking(content), [content]);
  const stillThinking = thinking !== null && !answer;
  const meta = streaming
    ? ''
    : replyMeta(end !== undefined ? { start, firstToken, end, stopped } : undefined);
  const actions = showActions && !streaming && !!answer;

  return (
    <View style={styles.reply}>
      {thinking ? (
        <Touchable
          style={styles.thoughtsToggle}
          onPress={() => setShowThoughts((v) => !v)}
          hitSlop={6}
          accessibilityRole="button"
          accessibilityState={{ expanded: showThoughts }}
          accessibilityLabel="Model reasoning">
          {!stillThinking ? (
            <Ionicons
              name={showThoughts ? 'chevron-down' : 'chevron-forward'}
              size={13}
              color={colors.textSecondary}
            />
          ) : null}
          <Text style={styles.thoughtsLabel}>{stillThinking ? 'Thinking…' : 'Thoughts'}</Text>
        </Touchable>
      ) : null}
      {thinking && (showThoughts || stillThinking) ? (
        <Text style={styles.thoughtsText}>{thinking}</Text>
      ) : null}
      {answer ? (
        streaming ? (
          <Text style={styles.replyText}>{answer}</Text>
        ) : (
          <Markdown style={markdownStyles}>{answer}</Markdown>
        )
      ) : !thinking ? (
        <Text style={styles.replyText}>…</Text>
      ) : null}
      {actions ? (
        <View style={styles.actionRow}>
          <CopyAction text={answer} />
          {onSpeak ? (
            <ActionIcon
              icon="volume-medium-outline"
              label="Read reply aloud"
              onPress={() => onSpeak(answer)}
            />
          ) : null}
          {onRegenerate ? (
            <ActionIcon icon="refresh-outline" label="Retry" onPress={onRegenerate} />
          ) : null}
          {meta ? (
            <Text style={[styles.replyMeta, styles.actionMeta]} numberOfLines={1}>
              {meta}
            </Text>
          ) : null}
        </View>
      ) : meta ? (
        <Text style={styles.replyMeta}>{meta}</Text>
      ) : null}
    </View>
  );
});

/** Shared type scale for the reply: 16px at ~1.45 line height, the size and
 *  rhythm of a reading app rather than a chat widget. */
const REPLY_SIZE = 16;
const REPLY_LINE = 23;

const createStyles = (colors: Colors) =>
  StyleSheet.create({
    // --- user ---
    userWrap: { alignSelf: 'stretch', alignItems: 'flex-end', marginTop: 14 },
    userBubble: {
      maxWidth: '85%',
      backgroundColor: colors.bubble,
      borderRadius: 20,
      paddingHorizontal: 15,
      paddingVertical: 10,
    },
    userText: { color: colors.text, fontSize: REPLY_SIZE, lineHeight: 22 },
    userMeta: { color: colors.textFaint, fontSize: 11.5, marginTop: 4, marginRight: 6 },
    bubbleImage: { width: 200, height: 200, borderRadius: 12, marginBottom: 6, resizeMode: 'cover' },

    // --- assistant ---
    reply: { alignSelf: 'stretch', marginTop: 10, paddingHorizontal: 2 },
    replyText: { color: colors.text, fontSize: REPLY_SIZE, lineHeight: REPLY_LINE },
    // No top margin: a settled reply is markdown, whose last paragraph already
    // carries its bottom margin. Plain-text rows (errors) add their own.
    replyMeta: { color: colors.textFaint, fontSize: 12 },
    errorMeta: { marginTop: 6 },
    actionRow: { flexDirection: 'row', alignItems: 'center', marginTop: -4, marginLeft: -7 },
    actionBtn: { width: 32, height: 32, alignItems: 'center', justifyContent: 'center' },
    actionMeta: { marginLeft: 6, flexShrink: 1 },
    thoughtsToggle: { flexDirection: 'row', alignItems: 'center', gap: 4, marginBottom: 4 },
    thoughtsLabel: { color: colors.textSecondary, fontSize: 13, fontWeight: '600' },
    thoughtsText: {
      color: colors.textFaint,
      fontSize: 14,
      lineHeight: 20,
      fontStyle: 'italic',
      marginBottom: 8,
    },
    errorRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 8 },
    errorIcon: { marginTop: 3 },
    errorText: { color: colors.danger, fontSize: 15, lineHeight: 22, flex: 1 },

    // --- machinery ---
    // One muted line, no surface: it sits in the reply column but must never
    // be mistaken for a reply. Tight vertical rhythm so consecutive tool calls
    // in one turn stack compactly.
    toolChip: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 7,
      alignSelf: 'stretch',
      marginTop: 4,
      paddingHorizontal: 2,
      minHeight: 22,
    },
    toolGlyph: { width: CHIP_ORB, height: CHIP_ORB, alignItems: 'center', justifyContent: 'center' },
    toolChipText: { color: colors.textSecondary, fontSize: 13.5, flexShrink: 1 },
    toolChipFailed: { color: colors.danger },

    // Confirmation card: a real surface with actions, not a chip — it is the
    // one row in the transcript that blocks the turn on the user.
    confirmCard: {
      alignSelf: 'flex-start',
      maxWidth: '90%',
      marginTop: 10,
      backgroundColor: colors.surface,
      borderRadius: 16,
      borderWidth: 1,
      borderColor: colors.borderStrong,
      paddingHorizontal: 14,
      paddingVertical: 12,
      gap: 12,
    },
    confirmHead: { flexDirection: 'row', alignItems: 'center', gap: 9 },
    confirmLabel: { color: colors.text, fontSize: 14.5, lineHeight: 20, flexShrink: 1 },
    confirmActions: { flexDirection: 'row', justifyContent: 'flex-end', gap: 8 },
    confirmBtn: { borderRadius: 999, paddingHorizontal: 18, paddingVertical: 9 },
    confirmDeny: { backgroundColor: colors.surfaceSunken },
    confirmDenyText: { color: colors.textSecondary, fontSize: 13.5, fontWeight: '600' },
    confirmAllow: { backgroundColor: colors.primary },
    confirmAllowText: { color: colors.onPrimary, fontSize: 13.5, fontWeight: '600' },

    // Planning steps sit visually *below* every other row — no surface, faint
    // text — because they are machinery the user opted into seeing, not part
    // of the conversation.
    planWrap: { alignSelf: 'flex-start', maxWidth: '90%', marginTop: 4, paddingLeft: 2 },
    planRow: { flexDirection: 'row', alignItems: 'center', gap: 5 },
    planText: { color: colors.textFaint, fontSize: 11.5, fontWeight: '600' },
    planJson: {
      color: colors.textFaint,
      fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace',
      fontSize: 11,
      lineHeight: 16,
      marginTop: 4,
      marginLeft: 17,
    },
  });

// Markdown theme for assistant answers. Neutral throughout: inline code and
// quotes used to be inked in the brand red, which put a third colour into
// ordinary prose. Links keep primary — they are the one thing in a reply you tap.
const createMarkdownStyles = (colors: Colors) => ({
  body: { color: colors.text, fontSize: REPLY_SIZE, lineHeight: REPLY_LINE },
  paragraph: { marginTop: 0, marginBottom: 10 },
  strong: { fontWeight: '700' as const },
  heading1: { fontSize: 21, lineHeight: 28, fontWeight: '700' as const, marginTop: 4, marginBottom: 6 },
  heading2: { fontSize: 18.5, lineHeight: 25, fontWeight: '700' as const, marginTop: 4, marginBottom: 6 },
  heading3: { fontSize: 16.5, lineHeight: 23, fontWeight: '700' as const, marginTop: 2, marginBottom: 4 },
  bullet_list: { marginBottom: 10 },
  ordered_list: { marginBottom: 10 },
  list_item: { marginBottom: 4 },
  code_inline: {
    backgroundColor: colors.surfaceSunken,
    color: colors.text,
    // The library's default draws a grey box around inline code; on dark it
    // read as a text field. The sunken fill alone marks it.
    borderWidth: 0,
    borderRadius: 4,
    paddingHorizontal: 4,
    fontSize: 14,
  },
  code_block: {
    backgroundColor: colors.surfaceSunken,
    color: colors.text,
    borderColor: colors.border,
    borderRadius: 10,
    padding: 12,
    fontSize: 13.5,
    marginBottom: 10,
  },
  fence: {
    backgroundColor: colors.surfaceSunken,
    color: colors.text,
    borderColor: colors.border,
    borderRadius: 10,
    padding: 12,
    fontSize: 13.5,
    marginBottom: 10,
  },
  blockquote: {
    backgroundColor: 'transparent',
    borderColor: colors.border,
    borderLeftWidth: 3,
    paddingHorizontal: 12,
    marginLeft: 0,
    marginBottom: 10,
  },
  link: { color: colors.primary },
  hr: { backgroundColor: colors.border, marginVertical: 12 },
  table: { borderColor: colors.border, marginBottom: 10 },
  th: { padding: 6 },
  td: { padding: 6 },
});
