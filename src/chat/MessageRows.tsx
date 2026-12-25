// The transcript's row components: the user's bubble, the assistant's reply,
// tool chips, confirmation cards and error rows.
//
// The user's turns are a bubble on the right; the assistant's replies are plain
// text on the page, full width, with no bubble at all: the reply is the content.
// Machinery (tool chips) is quieter still: one muted line each, so a turn with
// three tool calls stacks into three short lines instead of three pills.
//
// Every row is memoized on primitive props, so while the trailing reply
// streams (a token flush every 33 ms) none of the settled rows re-render.
// Callbacks passed in must be stable for that to hold — see app/index.tsx.
import * as Clipboard from 'expo-clipboard';
import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { Image, StyleSheet, Text, View } from 'react-native';
import Markdown from 'react-native-markdown-display';

import type { ToolName } from '@/src/engine/tools';
import { italic, radius, semibold, Touchable, type, useTheme, useThemedStyles, type Colors } from '@/src/theme';
import { Button } from '@/src/ui/Button';
import { TurningFlower } from '@/src/ui/Flower';
import { Icon, type IconName } from '@/src/ui/Icon';

import { splitLabel } from './labels';
import { createMarkdownStyles } from './markdownStyles';
import type { ToolStatus } from './rows';
import { StreamingAnswer } from './StreamingAnswer';
import { splitThinking } from './thinking';
import { formatClock, replyMeta } from './timing';

// Each tool's own sign, so "Read calendar" shows a calendar, "Set alarm" a clock, and so on.
const TOOL_ICONS: Record<ToolName, IconName> = {
  create_event: 'calendar-days',
  list_events: 'calendar-days',
  set_reminder: 'bell',
  set_alarm: 'alarm-clock',
  find_contact: 'contact',
  call: 'phone',
  send_sms: 'message-circle',
  send_email: 'mail',
  open_maps: 'map',
  open_url: 'external-link',
  web_search: 'search',
  read_page: 'globe',
  get_battery: 'battery-medium',
  read_clipboard: 'clipboard',
  copy_text: 'clipboard',
  set_brightness: 'sun',
  set_torch: 'flashlight',
  get_location: 'map-pin',
  find_media: 'images',
};
// Saved chats can hold tools that no longer exist.
const toolIcon = (name: string): IconName => TOOL_ICONS[name as ToolName] ?? 'wrench';

/** The tool's sign, and the flower that takes its place while it runs: one size, so the line keeps its height. */
const GLYPH = 18;

/**
 * Tool activity, as one muted line: glyph + label.
 *
 * While it runs the flower turns in the glyph's place. Done, the glyph is the
 * TOOL and a small green tick follows the words. A failure or a denial swaps the
 * glyph and adds a word, so that neither rests on colour alone.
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
          <TurningFlower size={GLYPH} />
        ) : (
          <Icon
            name={failed ? 'circle-alert' : denied ? 'circle-minus' : toolIcon(name)}
            size={16}
            color={failed ? colors.danger : colors.ink3}
          />
        )}
      </View>
      <Text style={[styles.toolChipText, failed && styles.toolChipFailed]} numberOfLines={1}>
        {label}
        {suffix}
      </Text>
      {status === 'done' ? <Icon name="check" size={15} color={colors.green} /> : null}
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
  const [what, detail] = splitLabel(label);
  return (
    <View style={styles.confirmCard}>
      <View style={styles.confirmHead}>
        <View style={styles.confirmTile}>
          <Icon name={toolIcon(name)} size={20} color={colors.deep} />
        </View>
        <View style={styles.confirmWords}>
          <Text style={styles.confirmWhat}>{what}</Text>
          {detail ? <Text style={styles.confirmDetail}>{detail}</Text> : null}
        </View>
      </View>
      <View style={styles.confirmActions}>
        <Button label="Deny" kind="quiet" onPress={() => onAnswer(id, false)} accessibilityLabel={`Deny: ${label}`} />
        <Button label="Allow" onPress={() => onAnswer(id, true)} accessibilityLabel={`Allow: ${label}`} />
      </View>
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
        <View style={styles.errorIcon}>
          <Icon name="circle-alert" size={17} color={colors.danger} />
        </View>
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
  icon: IconName;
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
      <Icon name={icon} size={17} color={colors.ink3} />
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
      icon={copied ? 'check' : 'copy'}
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
 * While `streaming`, only what is finished is drawn as markdown, each block
 * once, instead of re-parsing the whole growing string per frame.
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
            <Icon name={showThoughts ? 'chevron-down' : 'chevron-right'} size={14} color={colors.ink2} />
          ) : null}
          <Text style={styles.thoughtsLabel}>{stillThinking ? 'Thinking…' : 'Thoughts'}</Text>
        </Touchable>
      ) : null}
      {thinking && (showThoughts || stillThinking) ? (
        <Text style={styles.thoughtsText}>{thinking}</Text>
      ) : null}
      {answer ? (
        streaming ? (
          <StreamingAnswer text={answer} />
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
              icon="volume-2"
              label="Read reply aloud"
              onPress={() => onSpeak(answer)}
            />
          ) : null}
          {onRegenerate ? (
            <ActionIcon icon="rotate-cw" label="Retry" onPress={onRegenerate} />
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

const createStyles = (colors: Colors) =>
  StyleSheet.create({
    // --- user ---
    userWrap: { alignSelf: 'stretch', alignItems: 'flex-end', marginTop: 18 },
    userBubble: {
      maxWidth: '85%',
      backgroundColor: colors.bubble,
      borderRadius: 20,
      borderBottomRightRadius: 6,
      paddingHorizontal: 15,
      paddingVertical: 10,
    },
    userText: { ...type.body, color: colors.ink, lineHeight: 22 },
    userMeta: { ...type.meta, color: colors.ink3, fontSize: 12, marginTop: 4, marginRight: 6 },
    bubbleImage: { width: 200, height: 200, borderRadius: radius.md, marginBottom: 6, resizeMode: 'cover' },

    // --- assistant ---
    reply: { alignSelf: 'stretch', marginTop: 10, paddingHorizontal: 2 },
    replyText: { ...type.body, color: colors.ink },
    // No top margin: a settled reply is markdown, whose last paragraph already
    // carries its bottom margin. Plain-text rows (errors) add their own.
    replyMeta: { ...type.meta, color: colors.ink3, fontSize: 12.5 },
    errorMeta: { marginTop: 6 },
    actionRow: { flexDirection: 'row', alignItems: 'center', marginTop: -4, marginLeft: -7 },
    actionBtn: { width: 34, height: 32, alignItems: 'center', justifyContent: 'center' },
    actionMeta: { marginLeft: 6, flexShrink: 1 },
    thoughtsToggle: { flexDirection: 'row', alignItems: 'center', gap: 5, marginBottom: 4 },
    thoughtsLabel: { ...type.ui, color: colors.ink2 },
    thoughtsText: { ...type.note, ...italic, color: colors.ink3, marginBottom: 8 },
    errorRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 9 },
    errorIcon: { marginTop: 3 },
    errorText: { ...type.body, color: colors.danger, fontSize: 15, lineHeight: 22, flex: 1 },

    // --- machinery ---
    // One muted line, no surface: it sits in the reply column but must never
    // be mistaken for a reply. Tight vertical rhythm so consecutive tool calls
    // in one turn stack compactly.
    toolChip: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
      alignSelf: 'stretch',
      marginTop: 4,
      paddingHorizontal: 1,
      minHeight: 24,
    },
    toolGlyph: { width: GLYPH, height: GLYPH, alignItems: 'center', justifyContent: 'center' },
    toolChipText: { ...type.ui, color: colors.ink3, flexShrink: 1 },
    toolChipFailed: { color: colors.danger },

    // Confirmation card: a real surface with actions, not a chip. It is the
    // one row in the transcript that blocks the turn on the user.
    confirmCard: {
      alignSelf: 'flex-start',
      width: '92%',
      maxWidth: 420,
      marginTop: 12,
      backgroundColor: colors.sheet,
      borderRadius: radius.lg,
      borderWidth: 1,
      borderColor: colors.line,
      boxShadow: colors.lift,
      padding: 14,
      gap: 14,
    },
    confirmHead: { flexDirection: 'row', alignItems: 'center', gap: 12 },
    confirmTile: {
      width: 38,
      height: 38,
      borderRadius: radius.md,
      backgroundColor: colors.soft,
      alignItems: 'center',
      justifyContent: 'center',
    },
    confirmWords: { flex: 1 },
    confirmWhat: { ...type.row, ...semibold, color: colors.ink },
    confirmDetail: { ...type.meta, color: colors.ink3, marginTop: 1 },
    confirmActions: { flexDirection: 'row', justifyContent: 'flex-end', gap: 8 },
  });
