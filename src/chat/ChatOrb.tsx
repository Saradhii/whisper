// The chat screen's thinking orb — a thin adapter over expo-thinking-orbs'
// <ThinkingOrb>, mirroring src/voice/LiveOrb.tsx. The library is imported here
// and nowhere else in chat, and the phase→animation decision lives in
// orbPhase.ts, so replacing either is a one-file change.
//
// Deliberately UNTINTED. src/theme/palette.ts reserves violet for the voice
// surface — "violet on screen always means this is about talking" — and a
// waiting chat turn is not that. Omitting `color` takes the library's faithful
// grayscale ramp, which is the same neutral ink the three dots this replaces
// were drawn in, so the rule survives.
import { ThinkingOrb } from 'expo-thinking-orbs';
import { memo, useEffect, useState } from 'react';
import { StyleSheet, Text, View, type StyleProp, type TextStyle } from 'react-native';
import Animated, {
  Easing,
  useAnimatedStyle,
  useSharedValue,
  withRepeat,
  withSequence,
  withTiming,
} from 'react-native-reanimated';

import { useTheme, useThemedStyles, type Colors } from '@/src/theme';

import { orbLook, type ThinkingPhase } from './orbPhase';
import { elapsedLabel } from './timing';

/** Inline-with-text scale. The waiting row used to be a 40px orb in a filled
 *  pill; it now sits where the reply's first line will appear, so it takes the
 *  library's 20-point design (the one tuned to sit beside text) at about the
 *  height of that line. */
const ROW_ORB = 22;

/** How often the live elapsed counter repaints. Only the counter's own <Text>
 *  re-renders on the tick — never the transcript. */
const TICK_MS = 200;

/** Inline scale, matching the 17px Ionicon a settled chip shows in its place
 *  so the row does not change height when the tool finishes. */
export const CHIP_ORB = 18;

/**
 * The orb on its own, for callers that supply their own surround.
 *
 * `theme` is passed explicitly rather than left on its 'auto' default: 'auto'
 * reads the OS scheme, which is the wrong answer for a user who pinned light or
 * dark in Settings — the orb would ink itself for a background the app is not
 * drawing.
 */
export function ChatOrb({ phase, size }: { phase: ThinkingPhase; size: number }) {
  const { scheme } = useTheme();
  const { state, label } = orbLook(phase);
  return (
    <ThinkingOrb state={state} size={size} theme={scheme} accessibilityLabel={`${label}…`} />
  );
}

/** The label breathes rather than sitting dead next to a moving orb. Kept
 *  shallow (0.55→1) and slow: a second competing rhythm at full contrast reads
 *  as two things loading, not one thing working. */
function BreathingLabel({ text }: { text: string }) {
  const styles = useThemedStyles(createStyles);
  const t = useSharedValue(0);
  useEffect(() => {
    t.value = withRepeat(
      withSequence(
        withTiming(1, { duration: 900, easing: Easing.inOut(Easing.quad) }),
        withTiming(0, { duration: 900, easing: Easing.inOut(Easing.quad) }),
      ),
      -1,
    );
  }, [t]);
  const style = useAnimatedStyle(() => ({ opacity: 0.55 + 0.45 * t.value }));
  return <Animated.Text style={[styles.label, style]}>{text}</Animated.Text>;
}

/**
 * A live "4.2s" counter for a reply in progress, ticking on its own timer.
 *
 * Self-contained on purpose: the chat screen flushes tokens on a 33 ms timer
 * and memoizes every row so a flush touches only the streaming one. A counter
 * driven from the screen's state would re-render the whole screen on every
 * tick; this one's state lives here, so a tick repaints one <Text>.
 */
export const LiveElapsed = memo(function LiveElapsed({
  since,
  style,
}: {
  since: number;
  style?: StyleProp<TextStyle>;
}) {
  const styles = useThemedStyles(createStyles);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), TICK_MS);
    return () => clearInterval(id);
  }, []);
  return (
    <Text style={[styles.elapsed, style]} accessibilityLabel={`${elapsedLabel(since, now)} elapsed`}>
      {elapsedLabel(since, now)}
    </Text>
  );
});

/**
 * The waiting row shown under the transcript while the model is prefilling.
 *
 * Replaces the three bouncing dots. The dots said only "something is
 * happening"; on CPU the wait is several seconds and the interesting question
 * is *what* — planning, or writing up what a tool just returned — which the
 * phase now answers in both the animation and the word. `since` adds the other
 * question the user asked: how long has it been.
 *
 * No surface: it sits left-aligned where the reply's text will appear, in the
 * same column and type size, so the reply replaces it rather than appearing
 * beside it.
 */
export function ThinkingBubble({ phase, since }: { phase: ThinkingPhase; since?: number }) {
  const styles = useThemedStyles(createStyles);
  const { label } = orbLook(phase);
  return (
    <View style={styles.row} accessibilityRole="progressbar" accessibilityLabel={`${label}…`}>
      {/* The orb carries its own accessibilityLabel, which would be read out a
          second time after the row's. Hide it from the tree; the row speaks. */}
      <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
        <ChatOrb phase={phase} size={ROW_ORB} />
      </View>
      <BreathingLabel text={`${label}…`} />
      {since !== undefined ? <LiveElapsed since={since} /> : null}
    </View>
  );
}

const createStyles = (colors: Colors) =>
  StyleSheet.create({
    row: {
      alignSelf: 'flex-start',
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
      marginTop: 12,
      minHeight: 24,
    },
    label: { color: colors.textSecondary, fontSize: 15, fontWeight: '500' },
    // Tabular figures so the counter does not jitter as digits change width.
    elapsed: { color: colors.textFaint, fontSize: 13, fontVariant: ['tabular-nums'] },
  });
