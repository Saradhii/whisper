// The frame of every screen that is reached from the chat: the way back, the
// name, and what belongs to the whole screen.
import { router } from 'expo-router';
import type { ReactNode } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Touchable, type, useTheme, useThemedStyles, type Colors } from '@/src/theme';

import { Icon } from './Icon';

/** How far cards are from the edge of the screen. Words outside them sit a little further in. */
export const GUTTER = 16;

export function Screen({
  title,
  subtitle,
  actions,
  children,
}: {
  title: string;
  subtitle?: string;
  actions?: ReactNode;
  children: ReactNode;
}) {
  const { colors } = useTheme();
  const styles = useThemedStyles(createStyles);
  const insets = useSafeAreaInsets();
  // A link from a notification opens a screen with nothing behind it.
  const back = () => (router.canGoBack() ? router.back() : router.replace('/'));
  return (
    <View style={[styles.root, { paddingTop: insets.top }]}>
      <View style={styles.bar}>
        <Touchable style={styles.back} onPress={back} accessibilityRole="button" accessibilityLabel="Back">
          <Icon name="chevron-left" size={24} color={colors.ink} />
        </Touchable>
        <View style={styles.actions}>{actions}</View>
      </View>
      <View style={styles.head}>
        <Text style={styles.title} accessibilityRole="header">
          {title}
        </Text>
        {subtitle ? <Text style={styles.subtitle}>{subtitle}</Text> : null}
      </View>
      {children}
    </View>
  );
}

const createStyles = (colors: Colors) =>
  StyleSheet.create({
    root: { flex: 1, backgroundColor: colors.bg },
    bar: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 4, height: 52 },
    back: { width: 48, height: 48, alignItems: 'center', justifyContent: 'center' },
    actions: { flexDirection: 'row', alignItems: 'center' },
    head: { paddingHorizontal: GUTTER + 4, paddingBottom: 14 },
    title: { ...type.title, color: colors.ink },
    subtitle: { ...type.note, color: colors.ink3, marginTop: 2 },
  });
