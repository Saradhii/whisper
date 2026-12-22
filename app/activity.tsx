// What the last messages cost, step by step: how long the model took to read
// and to answer, which tools ran, and whether the GPU is in use. Kept in
// memory only (src/engine/trace.ts).
import { Ionicons } from '@expo/vector-icons';
import * as Clipboard from 'expo-clipboard';
import { router } from 'expo-router';
import { useSyncExternalStore } from 'react';
import { FlatList, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import type { TraceStep } from '@/src/engine/assistant';
import * as Trace from '@/src/engine/trace';
import { Touchable, useTheme, useThemedStyles, type Colors } from '@/src/theme';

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
    <View style={[styles.root, { paddingTop: insets.top }]}>
      <View style={styles.header}>
        <Touchable style={styles.backRow} onPress={() => router.back()} hitSlop={12}>
          <Ionicons name="chevron-back" size={18} color={colors.primary} />
          <Text style={styles.back}>Settings</Text>
        </Touchable>
        <View style={styles.titleRow}>
          <Text style={styles.title}>Activity & speed</Text>
          <View style={styles.actions}>
            <Touchable
              onPress={() => void Clipboard.setStringAsync(entries.map(asText).join('\n\n'))}
              hitSlop={10}
              accessibilityRole="button"
              accessibilityLabel="Copy activity">
              <Ionicons name="copy-outline" size={19} color={colors.icon} />
            </Touchable>
            <Touchable onPress={Trace.clear} hitSlop={10} accessibilityRole="button" accessibilityLabel="Clear activity">
              <Ionicons name="trash-outline" size={19} color={colors.icon} />
            </Touchable>
          </View>
        </View>
        <Text style={styles.subtitle}>Since the app was opened. Never saved.</Text>
      </View>

      <FlatList
        data={entries}
        keyExtractor={(e) => String(e.id)}
        contentContainerStyle={[styles.list, { paddingBottom: insets.bottom + 24 }]}
        ListEmptyComponent={<Text style={styles.empty}>Nothing yet. Send a message first.</Text>}
        renderItem={({ item }) => (
          <View style={styles.card}>
            <Text style={styles.cardTitle} numberOfLines={2}>
              {item.title}
            </Text>
            {item.totalMs !== undefined ? (
              <Text style={styles.time}>
                {item.firstMs !== undefined ? `first word ${seconds(item.firstMs)} · ` : ''}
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
          </View>
        )}
      />
    </View>
  );
}

const createStyles = (colors: Colors) =>
  StyleSheet.create({
    root: { flex: 1, backgroundColor: colors.bg },
    header: {
      paddingHorizontal: 16,
      paddingVertical: 12,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: colors.border,
    },
    backRow: { flexDirection: 'row', alignItems: 'center', marginBottom: 4 },
    back: { color: colors.primary, fontSize: 15 },
    titleRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
    title: { color: colors.text, fontSize: 18, fontWeight: '700' },
    subtitle: { color: colors.textSecondary, fontSize: 12, marginTop: 2 },
    actions: { flexDirection: 'row', gap: 18 },
    list: { padding: 12, gap: 10 },
    empty: { color: colors.textSecondary, textAlign: 'center', marginTop: 40 },
    card: { backgroundColor: colors.surface, borderRadius: 14, padding: 14, gap: 6 },
    cardTitle: { color: colors.text, fontSize: 14.5, fontWeight: '600' },
    time: { color: colors.primary, fontSize: 12.5, fontWeight: '600' },
    error: { color: colors.danger, fontSize: 13 },
    step: { color: colors.textSecondary, fontSize: 12.5, lineHeight: 18 },
  });
