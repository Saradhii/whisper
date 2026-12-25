// A setting that is on or off. The whole row is the control.
import { StyleSheet, Text, View } from 'react-native';
import Animated, { useAnimatedStyle, withTiming } from 'react-native-reanimated';

import { duration, easeOut, radius, Touchable, type, useThemedStyles, type Colors } from '@/src/theme';

export function SwitchRow({
  label,
  hint,
  value,
  onChange,
}: {
  label: string;
  hint: string;
  value: boolean;
  onChange: (value: boolean) => void;
}) {
  const styles = useThemedStyles(createStyles);
  const knob = useAnimatedStyle(
    () => ({ transform: [{ translateX: withTiming(value ? 18 : 0, { duration: duration.quick, easing: easeOut }) }] }),
    [value],
  );
  return (
    <Touchable
      style={styles.row}
      onPress={() => onChange(!value)}
      accessibilityRole="switch"
      accessibilityState={{ checked: value }}
      accessibilityLabel={label}
      accessibilityHint={hint}>
      <View style={styles.words}>
        <Text style={styles.label}>{label}</Text>
        <Text style={styles.hint}>{hint}</Text>
      </View>
      <View style={[styles.track, value && styles.on]}>
        <Animated.View style={[styles.knob, knob]} />
      </View>
    </Touchable>
  );
}

const createStyles = (colors: Colors) =>
  StyleSheet.create({
    row: { flexDirection: 'row', alignItems: 'center', gap: 16, paddingHorizontal: 16, paddingVertical: 13 },
    words: { flex: 1 },
    label: { ...type.row, color: colors.ink },
    hint: { ...type.meta, color: colors.ink3 },
    track: { width: 44, height: 26, borderRadius: radius.pill, padding: 3, backgroundColor: colors.lineStrong },
    on: { backgroundColor: colors.orange },
    knob: { width: 20, height: 20, borderRadius: 10, backgroundColor: colors.knob, boxShadow: colors.lift },
  });
