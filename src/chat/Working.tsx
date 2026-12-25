// The row under the transcript while a turn runs: the flower turns, a word says
// what the wait is for, and a counter says for how long.
import { memo, useEffect, useState } from 'react';
import { StyleSheet, Text, View, type StyleProp, type TextStyle } from 'react-native';

import { medium, type, useThemedStyles, type Colors } from '@/src/theme';
import { TurningFlower } from '@/src/ui/Flower';

import { phaseLabel, type ThinkingPhase } from './phase';
import { elapsedLabel } from './timing';

const FLOWER = 22;

/** How often the live elapsed counter repaints. Only the counter's own <Text>
 *  re-renders on the tick, never the transcript. */
const TICK_MS = 200;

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
 * Shown while there is nothing to read yet. No surface: it stands where the
 * reply's first line will be, in the same column and size, so the reply takes
 * its place rather than appearing beside it.
 */
export function Working({ phase, since }: { phase: ThinkingPhase; since?: number }) {
  const styles = useThemedStyles(createStyles);
  const label = phaseLabel(phase);
  return (
    <View style={styles.row} accessibilityRole="progressbar" accessibilityLabel={label}>
      <TurningFlower size={FLOWER} />
      <Text style={styles.label}>{label}</Text>
      {since !== undefined ? <LiveElapsed since={since} /> : null}
    </View>
  );
}

const createStyles = (colors: Colors) =>
  StyleSheet.create({
    row: { alignSelf: 'flex-start', flexDirection: 'row', alignItems: 'center', gap: 9, marginTop: 14, minHeight: 24 },
    label: { ...type.body, ...medium, color: colors.ink },
    // Tabular figures so the counter does not jitter as digits change width.
    elapsed: { ...type.meta, color: colors.ink3, fontVariant: ['tabular-nums'] },
  });
