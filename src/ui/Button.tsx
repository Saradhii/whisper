// Every button with words on it.
//
//   solid   commits: one per card or screen.
//   quiet   the other choice beside it.
//   plain   words alone, for what is seldom wanted.
//   danger  words alone, for what deletes.
//   delete  the same as the main choice of a dialog, where it needs a body.
import { StyleSheet, Text, type StyleProp, type ViewStyle } from 'react-native';

import { radius, semibold, Touchable, useTheme, useThemedStyles, type Colors } from '@/src/theme';

import { Icon, type IconName } from './Icon';

type Kind = 'solid' | 'quiet' | 'plain' | 'danger' | 'delete';

export function Button({
  label,
  onPress,
  kind = 'solid',
  size = 'md',
  icon,
  disabled = false,
  accessibilityLabel,
  style,
  testID,
}: {
  label: string;
  onPress: () => void;
  kind?: Kind;
  size?: 'md' | 'lg';
  icon?: IconName;
  disabled?: boolean;
  /** When the words alone do not say what they act on. */
  accessibilityLabel?: string;
  style?: StyleProp<ViewStyle>;
  testID?: string;
}) {
  const { colors } = useTheme();
  const styles = useThemedStyles(createStyles);
  const ink = { solid: colors.onButton, quiet: colors.ink, plain: colors.ink2, danger: colors.danger, delete: colors.danger }[kind];
  return (
    <Touchable
      style={[styles.button, styles[size], styles[kind], disabled && styles.disabled, style]}
      testID={testID}
      onPress={onPress}
      disabled={disabled}
      hitSlop={size === 'md' ? 4 : 0}
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      accessibilityLabel={accessibilityLabel ?? label}>
      {icon ? <Icon name={icon} size={size === 'lg' ? 20 : 18} color={ink} /> : null}
      <Text style={[size === 'lg' ? styles.wordsLg : styles.wordsMd, { color: ink }]}>{label}</Text>
    </Touchable>
  );
}

const createStyles = (colors: Colors) =>
  StyleSheet.create({
    button: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', borderRadius: radius.pill },
    md: { minHeight: 40, paddingHorizontal: 18, paddingVertical: 9, gap: 8 },
    lg: { minHeight: 54, paddingHorizontal: 26, paddingVertical: 14, gap: 10 },
    solid: { backgroundColor: colors.button, boxShadow: colors.lift },
    quiet: { backgroundColor: colors.well },
    plain: { paddingHorizontal: 12 },
    danger: { paddingHorizontal: 12 },
    delete: { backgroundColor: colors.well },
    disabled: { opacity: 0.4 },
    wordsMd: { ...semibold, fontSize: 14, letterSpacing: -0.11 },
    wordsLg: { ...semibold, fontSize: 16, letterSpacing: -0.13 },
  });
