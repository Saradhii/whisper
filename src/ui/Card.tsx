// A sheet on the page, and the small things that lie on it.
import { StyleSheet, Text, View, type StyleProp, type ViewStyle } from 'react-native';

import { radius, semibold, useThemedStyles, type Colors } from '@/src/theme';

export function Card({ children, style }: { children: React.ReactNode; style?: StyleProp<ViewStyle> }) {
  const styles = useThemedStyles(createStyles);
  return <View style={[styles.card, style]}>{children}</View>;
}

/** Between two rows of a card. `inset` keeps it clear of a leading icon. */
export function Rule({ inset = 0 }: { inset?: number }) {
  const styles = useThemedStyles(createStyles);
  return <View style={[styles.rule, { marginLeft: inset }]} />;
}

export function InUse({ label = 'In use' }: { label?: string }) {
  const styles = useThemedStyles(createStyles);
  return (
    <View style={styles.inUse}>
      <View style={styles.dot} />
      <Text style={styles.inUseText}>{label}</Text>
    </View>
  );
}

/** How far something is, 0..1. */
export function Progress({ value, style }: { value: number; style?: StyleProp<ViewStyle> }) {
  const styles = useThemedStyles(createStyles);
  return (
    <View style={[styles.track, style]}>
      <View style={[styles.done, { width: `${Math.min(1, Math.max(0, value)) * 100}%` }]} />
    </View>
  );
}

const createStyles = (colors: Colors) =>
  StyleSheet.create({
    card: {
      backgroundColor: colors.sheet,
      borderRadius: radius.lg,
      borderWidth: 1,
      borderColor: colors.line,
      boxShadow: colors.lift,
    },
    rule: { height: 1, backgroundColor: colors.line },
    track: { height: 6, borderRadius: 3, backgroundColor: colors.track, overflow: 'hidden' },
    done: { height: 6, borderRadius: 3, backgroundColor: colors.orange },
    inUse: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 7,
      borderRadius: radius.pill,
      backgroundColor: colors.soft,
      paddingLeft: 10,
      paddingRight: 12,
      paddingVertical: 4,
    },
    dot: { width: 6, height: 6, borderRadius: 3, backgroundColor: colors.orange },
    inUseText: { ...semibold, color: colors.deep, fontSize: 12.5, lineHeight: 17, letterSpacing: -0.1 },
  });
