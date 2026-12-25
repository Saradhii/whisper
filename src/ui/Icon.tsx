// The website's icons (Lucide), drawn from the app's own icon font. Decoration
// only: whatever an icon sits in carries the words for a screen reader.
import { StyleSheet, Text } from 'react-native';

import { iconFace, useTheme } from '@/src/theme';

import { ICONS } from './icons.gen';

export type IconName = keyof typeof ICONS;

export function Icon({ name, size = 20, color }: { name: IconName; size?: number; color?: string }) {
  const { colors } = useTheme();
  return (
    <Text
      allowFontScaling={false}
      accessible={false}
      importantForAccessibility="no"
      style={[styles.icon, { fontSize: size, lineHeight: size, width: size, height: size, color: color ?? colors.ink2 }]}>
      {String.fromCodePoint(ICONS[name])}
    </Text>
  );
}

const styles = StyleSheet.create({ icon: { ...iconFace, includeFontPadding: false, textAlign: 'center' } });
