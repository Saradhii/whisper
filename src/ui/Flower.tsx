// The mark. It turns, slowly, while Whisper is working: the same sign in the
// chat, on a running tool and in voice mode.
import { useEffect } from 'react';
import { Image } from 'react-native';
import Animated, { cancelAnimation, Easing, useAnimatedStyle, useSharedValue, withRepeat, withTiming } from 'react-native-reanimated';

import { TURN_MS, useTheme } from '@/src/theme';

const MARK = require('@/assets/flower.png') as number;

export function Flower({ size, color }: { size: number; color?: string }) {
  const { colors } = useTheme();
  return <Image source={MARK} style={{ width: size, height: size }} tintColor={color ?? colors.orange} accessible={false} fadeDuration={0} />;
}

export function TurningFlower({ size }: { size: number }) {
  const turn = useSharedValue(0);
  useEffect(() => {
    turn.set(withRepeat(withTiming(360, { duration: TURN_MS, easing: Easing.linear }), -1));
    return () => cancelAnimation(turn);
  }, [turn]);
  const style = useAnimatedStyle(() => ({ transform: [{ rotate: `${turn.get()}deg` }] }));
  return (
    <Animated.View style={[{ width: size, height: size }, style]}>
      <Flower size={size} />
    </Animated.View>
  );
}
