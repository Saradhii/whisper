// What the last messages cost, step by step: how long the model took to read
// and to answer, which tools ran, and whether the GPU is in use. Kept in
// memory only (src/engine/trace.ts).
import * as Clipboard from 'expo-clipboard';
import { useSyncExternalStore } from 'react';
import { FlatList, StyleSheet, Text } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import type { TraceStep } from '@/src/engine/assistant';
import * as Trace from '@/src/engine/trace';
import { mono, Touchable, type, useTheme, useThemedStyles, type Colors } from '@/src/theme';
import { Card } from '@/src/ui/Card';
import { Icon } from '@/src/ui/Icon';
import { GUTTER, Screen } from '@/src/ui/Screen';

const seconds = (ms: number): string => (ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`);

function describeStep(s: TraceStep): string {
  if (s.kind === 'tool') return `${s.name} ${JSON.stringify(s.args)} · ${seconds(s.ms)}\n${s.result}`;
  const { inputTokens, inputMs, firstTextMs, outputTokens, totalMs } = s.stats;
  const parts = [`read ${inputTokens} tokens in ${seconds(inputMs)}`];
  const writing = (totalMs - Math.max(firstTextMs, 0)) / 1000;
  if (outputTokens > 0) {
    // The first token is not part of the time after it.
    const rate = outputTokens > 4 && writing > 0 ? ` at ${Math.round((outputTokens - 1) / writing)} per second` : '';
    parts.push(`wrote ${outputTokens}${rate}`);
  }
  return `Model · ${parts.join(', ')}`;
}

const asText = (e: Trace.TraceEntry): string =>
  [
    e.title,
    [e.firstMs !== undefined ? `first word ${seconds(e.firstMs)}` : '', e.totalMs !== undefined ? `total ${seconds(e.totalMs)}` : '']
      .filter(Boolean)
      .join(' · '),
    e.error ?? '',
    e.detail ?? '',
    ...e.steps.map(describeStep),
  ]
    .filter(Boolean)
    .join('\n');

export default function ActivityScreen() {
  const { colors } = useTheme();
  const styles = useThemedStyles(createStyles);
  const insets = useSafeAreaInsets();
  const entries = useSyncExternalStore(Trace.subscribe, Trace.list);

  return (
    <Screen
      title="Activity and speed"
      subtitle="Since the app was opened. Never saved."
      actions={
        entries.length > 0 ? (
          <>
            <Touchable
              style={styles.action}
              onPress={() => void Clipboard.setStringAsync(entries.map(asText).join('\n\n'))}
              accessibilityRole="button"
              accessibilityLabel="Copy activity">
              <Icon name="copy" size={20} color={colors.ink2} />
            </Touchable>
            <Touchable style={styles.action} onPress={Trace.clear} accessibilityRole="button" accessibilityLabel="Clear activity">
              <Icon name="trash-2" size={20} color={colors.ink2} />
            </Touchable>
          </>
        ) : null
      }>
      <FlatList
        data={entries}
        keyExtractor={(e) => String(e.id)}
        contentContainerStyle={[styles.list, { paddingBottom: insets.bottom + 24 }]}
        ListEmptyComponent={<Text style={styles.empty}>Nothing yet. Send a message first.</Text>}
        renderItem={({ item }) => (
          <Card style={styles.card}>
            <Text style={styles.title} numberOfLines={2}>
              {item.title}
            </Text>
            {item.totalMs !== undefined ? (
              <Text style={styles.time}>
                {item.firstMs !== undefined ? `First word ${seconds(item.firstMs)} · ` : ''}
                {seconds(item.totalMs)} in all
              </Text>
            ) : null}
            {item.error ? <Text style={styles.error}>{item.error}</Text> : null}
            {item.detail ? <Text style={styles.step}>{item.detail}</Text> : null}
            {item.steps.map((s, i) => (
              <Text key={i} style={styles.step} numberOfLines={8}>
                {describeStep(s)}
              </Text>
            ))}
          </Card>
        )}
      />
    </Screen>
  );
}

const createStyles = (colors: Colors) =>
  StyleSheet.create({
    action: { width: 46, height: 48, alignItems: 'center', justifyContent: 'center' },
    list: { paddingHorizontal: GUTTER, paddingTop: 4, gap: 12 },
    empty: { ...type.note, color: colors.ink3, marginHorizontal: 4, marginTop: 8 },
    card: { padding: 16, gap: 6 },
    title: { ...type.heading, color: colors.ink, fontSize: 16 },
    time: { ...type.ui, color: colors.deep },
    error: { ...type.meta, color: colors.danger },
    // What the machine did, in the machine's own type.
    step: { ...mono, color: colors.ink2, fontSize: 12, lineHeight: 18 },
  });
