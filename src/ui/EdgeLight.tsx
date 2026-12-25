// A light that wanders round the edge of the message box while a new chat waits
// for its first words. It goes round a few times and then rests: nothing should
// keep a phone's screen busy for as long as it lies on the table.
import { Canvas, RoundedRect, SweepGradient, vec } from '@shopify/react-native-skia';
import { useEffect } from 'react';
import { StyleSheet } from 'react-native';
import Animated, {
  cancelAnimation,
  Easing,
  useAnimatedStyle,
  useDerivedValue,
  useReducedMotion,
  useSharedValue,
  withDelay,
  withTiming,
} from 'react-native-reanimated';

import { duration, useTheme } from '@/src/theme';

const ROUND_MS = 5000;
const ROUNDS = 6;
/** Room for the glow outside the edge. */
const MARGIN = 10;
/** The lit part of the circle: a head with a longer tail. */
const SHARE = [0, 0.5, 0.56, 0.64, 0.74, 0.82, 1];
const ALPHA = ['00', '00', '26', 'f2', '33', '00', '00'];
/** The line itself, and wider, fainter ones that make it shine. */
const STROKES = [
  { width: 12, opacity: 0.05 },
  { width: 8, opacity: 0.08 },
  { width: 4.5, opacity: 0.16 },
  { width: 1.5, opacity: 1 },
];

export function EdgeLight({ width, height, radius }: { width: number; height: number; radius: number }) {
  const { colors } = useTheme();
  const still = useReducedMotion();
  const turn = useSharedValue(0);
  const shown = useSharedValue(0);

  useEffect(() => {
    if (still) return;
    turn.set(0);
    turn.set(withTiming(ROUNDS, { duration: ROUND_MS * ROUNDS, easing: Easing.linear }));
    shown.set(withTiming(1, { duration: duration.slow }, () => {
      'worklet';
      shown.set(withDelay(ROUND_MS * (ROUNDS - 0.5), withTiming(0, { duration: 2 * duration.slow })));
    }));
    return () => {
      cancelAnimation(turn);
      cancelAnimation(shown);
    };
  }, [still, turn, shown]);

  const middle = vec(MARGIN + width / 2, MARGIN + height / 2);
  const transform = useDerivedValue(() => [{ rotate: turn.get() * 2 * Math.PI }]);
  const fade = useAnimatedStyle(() => ({ opacity: shown.get() }));
  if (still || width === 0) return null;

  return (
    <Animated.View style={[styles.place, fade]} pointerEvents="none">
      <Canvas style={StyleSheet.absoluteFill} pointerEvents="none">
        {STROKES.map((s) => (
          <RoundedRect
            key={s.width}
            x={MARGIN + 0.75}
            y={MARGIN + 0.75}
            width={width - 1.5}
            height={height - 1.5}
            r={radius - 0.75}
            style="stroke"
            strokeWidth={s.width}
            opacity={s.opacity}>
            <SweepGradient c={middle} origin={middle} transform={transform} positions={SHARE} colors={ALPHA.map((a) => colors.orange + a)} />
          </RoundedRect>
        ))}
      </Canvas>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  place: { position: 'absolute', top: -MARGIN, left: -MARGIN, right: -MARGIN, bottom: -MARGIN },
});
