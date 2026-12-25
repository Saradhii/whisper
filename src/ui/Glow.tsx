// The light of glow.ts, behind the lower part of a screen or all of it.
import { Canvas, Fill, Shader, Skia } from '@shopify/react-native-skia';
import { useMemo } from 'react';
import { StyleSheet } from 'react-native';
import Animated, { FadeIn, FadeOut } from 'react-native-reanimated';
import { useSafeAreaFrame } from 'react-native-safe-area-context';

import { duration, useTheme } from '@/src/theme';

import { GLOW_SKSL, glowUniforms, type GlowName } from './glow';

/** Without it the page is simply plain. */
const effect = (() => {
  try {
    return Skia.RuntimeEffect.Make(GLOW_SKSL);
  } catch {
    return null;
  }
})();

/** Nothing of the home light reaches higher than this. */
const HOME_HEIGHT = 430;

export function Glow({ name }: { name: GlowName }) {
  const { colors, scheme } = useTheme();
  const { width, height } = useSafeAreaFrame();
  const top = name === 'home' ? Math.max(0, height - HOME_HEIGHT) : 0;
  const uniforms = useMemo(
    () => glowUniforms(name, scheme, colors.bg, width, height, top),
    [name, scheme, colors.bg, width, height, top],
  );
  if (!effect) return null;
  return (
    <Animated.View
      style={[styles.place, { height: height - top }]}
      pointerEvents="none"
      entering={FadeIn.duration(duration.slow)}
      exiting={FadeOut.duration(duration.base)}>
      <Canvas style={StyleSheet.absoluteFill} pointerEvents="none">
        <Fill>
          <Shader source={effect} uniforms={uniforms} />
        </Fill>
      </Canvas>
    </Animated.View>
  );
}

const styles = StyleSheet.create({ place: { position: 'absolute', left: 0, right: 0, bottom: 0 } });
