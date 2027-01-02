// The app's own question to the user: a sheet that rises from the lower edge,
// where a thumb is. Android's dialog brings its own typeface, colours and
// corners, and looked like another app speaking.
//
// `ask` can be called from anywhere; DialogHost, once in the root layout, draws
// it. One at a time: a new question takes the place of the one on screen.
import { useEffect, useState, useSyncExternalStore } from 'react';
import { Modal, ScrollView, StyleSheet, Text, View } from 'react-native';
import Animated, { runOnJS, useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';
import { SafeAreaProvider, useSafeAreaInsets } from 'react-native-safe-area-context';

import { duration, easeOut, radius, Touchable, type, useTheme, useThemedStyles, type Colors } from '@/src/theme';

import { useArrival } from './arrival';
import { Button } from './Button';
import { Rule } from './Card';
import { Icon, type IconName } from './Icon';

export type Choice = {
  label: string;
  /** With an icon the choice is a row of a menu, without one a button. */
  icon?: IconName;
  /** The first button commits unless it says otherwise; the others are quiet. */
  kind?: 'solid' | 'quiet' | 'delete';
  onPress?: () => void;
};

export type Question = {
  title: string;
  message?: string;
  /** At most this many lines of the message, for quoting something long. */
  lines?: number;
  choices: readonly Choice[];
  /** Words of the way out. Null for a message that only has to be read. */
  cancel?: string | null;
};

let current: Question | null = null;
const listeners = new Set<() => void>();
const change = (next: Question | null) => {
  current = next;
  listeners.forEach((l) => l());
};
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};
const get = () => current;

export const ask = (question: Question) => change(question);
/** Something went wrong and there is nothing to choose. */
export const tell = (title: string, message: string) =>
  change({ title, message, choices: [{ label: 'OK' }], cancel: null });

export function DialogHost() {
  const question = useSyncExternalStore(subscribe, get);
  // Kept while it leaves, so that it leaves with its words on it.
  const [shown, setShown] = useState<Question | null>(null);
  if (question && question !== shown) setShown(question);
  if (!shown) return null;
  return (
    <Modal visible transparent animationType="none" statusBarTranslucent navigationBarTranslucent onRequestClose={() => change(null)}>
      {/* A modal is a window of its own, with edges of its own. */}
      <SafeAreaProvider>
        <Sheet question={shown} open={question !== null} onGone={() => setShown(null)} />
      </SafeAreaProvider>
    </Modal>
  );
}

function Sheet({ question, open, onGone }: { question: Question; open: boolean; onGone: () => void }) {
  const { colors } = useTheme();
  const styles = useThemedStyles(createStyles);
  const insets = useSafeAreaInsets();
  const shown = useSharedValue(0);
  const { mark, onArrived } = useArrival();

  useEffect(() => {
    if (open) {
      shown.set(
        withTiming(1, { duration: duration.base, easing: easeOut }, (finished) => {
          'worklet';
          if (finished) runOnJS(onArrived)();
        }),
      );
    } else {
      shown.set(
        withTiming(0, { duration: duration.quick }, (finished) => {
          'worklet';
          if (finished) runOnJS(onGone)();
        }),
      );
    }
    // onGone only clears the host's state: which one is called does not matter.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, shown, onArrived]);

  const scrim = useAnimatedStyle(() => ({ opacity: shown.get() }));
  const card = useAnimatedStyle(() => ({ opacity: shown.get(), transform: [{ translateY: 40 * (1 - shown.get()) }] }));

  const choose = (choice?: Choice) => {
    if (!open) return; // on its way out: a second tap is not a second answer
    // Closed first, so that a choice may ask the next question.
    change(null);
    choice?.onPress?.();
  };
  const rows = question.choices.filter((c) => c.icon);
  const buttons = question.choices.filter((c) => !c.icon);
  const cancel = question.cancel === undefined ? 'Cancel' : question.cancel;

  return (
    <View nativeID={mark} style={styles.root} accessibilityViewIsModal>
      <Animated.View style={[styles.scrim, scrim]}>
        <Touchable
          feedback="none"
          style={styles.fill}
          onPress={() => choose()}
          accessibilityRole="button"
          accessibilityLabel="Close"
        />
      </Animated.View>
      <Animated.View style={[styles.card, { marginBottom: insets.bottom + 12, marginTop: insets.top + 12 }, card]}>
        <ScrollView style={styles.words} contentContainerStyle={styles.wordsIn} alwaysBounceVertical={false}>
          <Text style={styles.title} accessibilityRole="header">
            {question.title}
          </Text>
          {question.message ? (
            <Text style={styles.message} numberOfLines={question.lines}>
              {question.message}
            </Text>
          ) : null}
        </ScrollView>
        {rows.length > 0 ? (
          <View style={styles.rows}>
            {rows.map((c) => (
              <View key={c.label}>
                <Rule />
                <Touchable style={styles.row} onPress={() => choose(c)} accessibilityRole="button" accessibilityLabel={c.label}>
                  <Icon name={c.icon!} size={20} color={colors.ink2} />
                  <Text style={styles.rowText}>{c.label}</Text>
                </Touchable>
              </View>
            ))}
            <Rule />
          </View>
        ) : null}
        <View style={styles.buttons}>
          {buttons.map((c, i) => (
            <Button
              key={c.label}
              // For the emulator tests: the words can be on the screen behind it, too.
              testID={i === 0 ? 'dialog-confirm' : undefined}
              label={c.label}
              size="lg"
              kind={c.kind ?? (i === 0 ? 'solid' : 'quiet')}
              onPress={() => choose(c)}
            />
          ))}
          {cancel ? <Button label={cancel} size="lg" kind="plain" onPress={() => choose()} /> : null}
        </View>
      </Animated.View>
    </View>
  );
}

const createStyles = (colors: Colors) =>
  StyleSheet.create({
    root: { flex: 1, justifyContent: 'flex-end' },
    fill: { flex: 1 },
    scrim: { ...StyleSheet.absoluteFillObject, backgroundColor: colors.scrim },
    card: {
      flexShrink: 1,
      marginHorizontal: 12,
      width: 'auto',
      maxWidth: 520,
      backgroundColor: colors.sheet,
      borderRadius: radius.xl,
      borderWidth: 1,
      borderColor: colors.line,
      boxShadow: colors.float,
    },
    words: { flexGrow: 0, flexShrink: 1 },
    wordsIn: { paddingHorizontal: 22, paddingTop: 22, paddingBottom: 20 },
    title: { ...type.heading, color: colors.ink, fontSize: 20, lineHeight: 26, letterSpacing: -0.45 },
    message: { ...type.note, color: colors.ink2, fontSize: 15, lineHeight: 22, marginTop: 6 },
    rows: { paddingHorizontal: 22 },
    row: { flexDirection: 'row', alignItems: 'center', gap: 14, minHeight: 54 },
    rowText: { ...type.row, color: colors.ink },
    buttons: { paddingHorizontal: 14, paddingBottom: 12, gap: 6 },
  });
