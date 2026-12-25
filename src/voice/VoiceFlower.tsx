// The flower of voice mode. Its petals follow the voice, the user's or
// Whisper's own; while there is something to work out it turns, as it does in
// the chat. What a petal does is in petals.ts.
import { Canvas, LinearGradient, Path, usePathValue, vec } from '@shopify/react-native-skia';
import { useEffect } from 'react';
import { useFrameCallback, useReducedMotion, useSharedValue, type SharedValue } from 'react-native-reanimated';

import { useTheme } from '@/src/theme';

import { addFlower, approach, spin, spread, talking, type Bands } from './petals';

export type FlowerMood = 'waiting' | 'listening' | 'thinking' | 'speaking' | 'stopped';

const LABELS: Record<FlowerMood, string> = {
  waiting: 'Getting ready',
  listening: 'Listening',
  thinking: 'Thinking',
  speaking: 'Speaking',
  stopped: 'Live conversation stopped',
};

/** The space it needs with every petal at its longest. */
export const FLOWER_BOX = 320;
const SIZE = 74;
/** The shade behind it: a little larger, and a little late. */
const SHADE_SIZE = 92;
const SHADE_LAG_MS = 110;
const REST: Bands = [0, 0, 0, 0, 0];

export default function VoiceFlower({
  mood,
  level,
  size = FLOWER_BOX,
}: {
  mood: FlowerMood;
  /** The microphone, 0..1. */
  level: SharedValue<number>;
  /** Of the whole square, for screens with less room. */
  size?: number;
}) {
  const { colors } = useTheme();
  const still = useReducedMotion();
  const now = useSharedValue<FlowerMood>(mood);
  useEffect(() => now.set(mood), [mood, now]);

  const frame = useSharedValue({ t: 0, loud: 0, bands: REST, shade: REST, angle: 0, speed: 0 });
  useFrameCallback(({ timeSincePreviousFrame }) => {
    const dt = Math.min(64, timeSincePreviousFrame ?? 16);
    const f = frame.get();
    const t = f.t + dt / 1000;
    const is = now.get();
    const goal = is === 'listening' ? level.get() : is === 'speaking' ? talking(t) : 0;
    // Quick to rise with a syllable, slower to let go of it.
    const loud = approach(f.loud, goal, dt, goal > f.loud ? 55 : 190);
    const bands = is === 'stopped' ? (f.bands.map((b) => approach(b, 0, dt, 260)) as Bands) : spread(loud, still ? 0 : t);
    const shade = f.shade.map((b, i) => approach(b, bands[i] ?? 0, dt, SHADE_LAG_MS)) as Bands;
    const turned = spin(f.angle, f.speed, !still && (is === 'thinking' || is === 'waiting'), dt);
    frame.set({ t, loud, bands, shade, ...turned });
  });

  const k = size / FLOWER_BOX;
  const middle = size / 2;
  const flower = usePathValue((path) => {
    'worklet';
    const f = frame.get();
    addFlower(path, middle, middle, SIZE * k, f.bands, f.angle);
  });
  const shade = usePathValue((path) => {
    'worklet';
    const f = frame.get();
    addFlower(path, middle, middle, SHADE_SIZE * k, f.shade, f.angle);
  });

  const stopped = mood === 'stopped';
  const [from, to] = stopped ? [colors.ink4, colors.ink4] : colors.petals;
  return (
    <Canvas
      style={{ width: size, height: size }}
      accessible
      accessibilityRole="image"
      accessibilityLabel={LABELS[mood]}>
      <Path path={shade} color={to} opacity={0.13} />
      <Path path={flower}>
        <LinearGradient start={vec(middle, middle - 120 * k)} end={vec(middle, middle + 120 * k)} colors={[from, to]} />
      </Path>
    </Canvas>
  );
}
