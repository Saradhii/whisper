// A choice between a few, drawn as one control. The thumb slides because it is
// one thing that moves, not a ground per option.
import { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import Animated, { useAnimatedStyle, withTiming } from 'react-native-reanimated';

import { duration, easeOut, medium, radius, semibold, Touchable, useThemedStyles, type Colors } from '@/src/theme';

const PAD = 3;

export function Segmented<T extends string | number>({
  label,
  options,
  value,
  onChange,
}: {
  /** What is being chosen, for a screen reader. */
  label: string;
  options: readonly { value: T; label: string }[];
  value: T;
  onChange: (value: T) => void;
}) {
  const styles = useThemedStyles(createStyles);
  const [width, setWidth] = useState(0);
  const each = Math.max(0, width - 2 * PAD) / options.length;
  // -1 is a value from an older version that is none of the options.
  const at = options.findIndex((o) => o.value === value);
  const thumb = useAnimatedStyle(
    () => ({ transform: [{ translateX: withTiming(Math.max(at, 0) * each, { duration: duration.base, easing: easeOut }) }] }),
    [at, each],
  );

  return (
    <View
      style={styles.track}
      onLayout={(e) => setWidth(e.nativeEvent.layout.width)}
      accessibilityRole="radiogroup"
      accessibilityLabel={label}>
      {at >= 0 && width > 0 ? <Animated.View style={[styles.thumb, { width: each }, thumb]} /> : null}
      {options.map((o, i) => (
        <Touchable
          key={o.value}
          feedback="none"
          style={styles.option}
          onPress={() => onChange(o.value)}
          accessibilityRole="radio"
          accessibilityState={{ checked: i === at }}
          accessibilityLabel={`${label}: ${o.label}`}>
          <Text style={[styles.words, i === at && styles.chosen]} numberOfLines={1}>
            {o.label}
          </Text>
        </Touchable>
      ))}
    </View>
  );
}

const createStyles = (colors: Colors) =>
  StyleSheet.create({
    track: { flexDirection: 'row', backgroundColor: colors.well, borderRadius: radius.pill, padding: PAD },
    thumb: {
      position: 'absolute',
      top: PAD,
      bottom: PAD,
      left: PAD,
      borderRadius: radius.pill,
      backgroundColor: colors.thumb,
      boxShadow: colors.lift,
    },
    option: { flex: 1, minHeight: 38, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 6 },
    words: { ...medium, color: colors.ink3, fontSize: 14, letterSpacing: -0.11 },
    chosen: { ...semibold, color: colors.ink },
  });
