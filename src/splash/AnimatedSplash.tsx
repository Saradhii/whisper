// The opening: a sun rises behind fluted glass, is eclipsed, and the ring opens
// into a horizon while the flower (the app's mark) opens where the sun was.
// What it looks like at a given moment is in dawn.ts and dawnShader.ts; this
// file only runs the clock, draws, and decides when to get out of the way.
//
// The chat mounts, and starts to load the model, underneath the entire time. The
// opening never waits for that and never adds to it: it ends by itself, a tap
// ends it sooner, and after the first time it is the short version. The one
// exception is the very first launch, when there is no model and so nothing
// underneath to get to yet: that one ends on a button.
//
// Mounted only by the root layout, so it plays on cold start and never on
// resume from background (no remount). Respects reduce-motion.
import { InstrumentSans_400Regular } from '@expo-google-fonts/instrument-sans/400Regular';
import { InstrumentSans_600SemiBold } from '@expo-google-fonts/instrument-sans/600SemiBold';
import {
  BlurMask,
  Canvas,
  Fill,
  Group,
  Path,
  Shader,
  Skia,
  Text as SkiaText,
  useFont,
  type SkFont,
} from '@shopify/react-native-skia';
import { useEffect, useMemo, useRef, useState } from 'react';
import { AccessibilityInfo, PixelRatio, Pressable, StyleSheet, Text, View } from 'react-native';
import Animated, {
  Easing,
  ReduceMotion,
  runOnJS,
  useAnimatedReaction,
  useAnimatedStyle,
  useDerivedValue,
  useFrameCallback,
  useSharedValue,
  withDelay,
  withSequence,
  withTiming,
  type SharedValue,
} from 'react-native-reanimated';
import { useSafeAreaFrame, useSafeAreaInsets } from 'react-native-safe-area-context';

import { Touchable, useTheme } from '@/src/theme';

import {
  BUTTON,
  END,
  flowerPath,
  LINE,
  LOOKS,
  NAME,
  outCubic,
  part,
  piece,
  SHORT_END,
  shortened,
  stage,
  uniforms,
  type Scheme,
} from './dawn';

/**
 * welcome: the first launch, with nothing installed. All of it, then a button.
 * full:    the first time for someone who already has a model. All of it.
 * short:   every launch after that.
 */
export type Opening = 'welcome' | 'full' | 'short';

/** The way out: the opening fades off the app underneath. */
const LEAVE_MS = 360;
const SKIP_MS = 220;
/** How long the finished picture stands still when motion is reduced. */
const STILL_MS = 1100;
/** The system's splash fades off the opening, which has the same ground. Nothing should happen under it. */
export const SYSTEM_FADE_MS = 150;
/** A frame that takes no longer than this is on time; and how long to wait for one before starting anyway. */
const ON_TIME_MS = 40;
const PATIENCE_MS = 1000;
/** On the welcome screen the light keeps breathing while nobody taps. After a minute it rests. */
const BREATHE_S = 60;

// Reduce-motion is handled here, by showing the finished picture. Left to
// itself, Reanimated would also drop the delay that keeps it on screen.
const NEVER = ReduceMotion.Never;
function linear(seconds: number) {
  'worklet';
  return { duration: seconds * 1000, easing: Easing.linear, reduceMotion: NEVER };
}

// A missing shader must not take the cold start down with it: every launch goes
// through here. Without one it is the flower and the name on the plain ground.
const effects = Object.fromEntries(
  (['light', 'dark'] as const).map((scheme) => {
    try {
      return [scheme, Skia.RuntimeEffect.Make(LOOKS[scheme].sksl)];
    } catch {
      return [scheme, null];
    }
  }),
) as Record<Scheme, ReturnType<typeof Skia.RuntimeEffect.Make>>;

export default function AnimatedSplash({ opening, onDone }: { opening: Opening; onDone: () => void }) {
  const { scheme } = useTheme();
  const { width, height } = useSafeAreaFrame();
  const insets = useSafeAreaInsets();
  const place = useMemo(() => stage(width, height, insets.bottom), [width, height, insets.bottom]);
  const look = useMemo(() => {
    const { sksl: _, ...rest } = LOOKS[scheme]; // the source need not travel to the UI thread
    return rest;
  }, [scheme]);
  const effect = effects[scheme];
  const nameFont = useFont(InstrumentSans_600SemiBold, NAME.size);
  const lineFont = useFont(InstrumentSans_400Regular, LINE.size);

  const clock = useSharedValue(0); // seconds since the start
  const exit = useSharedValue(0); // 0 covers the app .. 1 gone
  const still = useSharedValue(false); // motion is reduced
  const begun = useSharedValue(false);
  const leaving = useRef(false);

  const t = useDerivedValue(() => (opening === 'short' ? shortened(clock.value) : clock.value), [opening]);

  const begin = () => {
    'worklet';
    begun.set(true);
    if (still.value) clock.set(END);
    if (opening === 'welcome') {
      if (!still.value) clock.set(withTiming(END + BREATHE_S, linear(END + BREATHE_S)));
      return; // the button ends it
    }
    const lasts = opening === 'short' ? SHORT_END : END;
    // The clock runs on during the fade: the light must not freeze first.
    if (!still.value) clock.set(withTiming(lasts + LEAVE_MS / 1000, linear(lasts + LEAVE_MS / 1000)));
    exit.set(
      withDelay(
        still.value ? STILL_MS : lasts * 1000,
        withTiming(1, { duration: LEAVE_MS, easing: Easing.in(Easing.quad), reduceMotion: NEVER }, (finished) => {
          'worklet';
          if (finished) runOnJS(onDone)();
        }),
        NEVER,
      ),
    );
  };

  // The busiest moment of the app's life is the one in which this has to start:
  // the system's splash is still on top, the chat is mounting, and the first
  // frame compiles the shader. A clock that ran meanwhile would skip the
  // sunrise, so it waits, on an empty ground, for the first frame that is on time.
  const waiting = useFrameCallback((frame) => {
    'worklet';
    if (begun.value) return;
    const since = frame.timeSinceFirstFrame;
    const onTime = (frame.timeSincePreviousFrame ?? Infinity) < ON_TIME_MS;
    if (since > PATIENCE_MS || (since > SYSTEM_FADE_MS && onTime)) begin();
  }, false);

  useEffect(() => {
    let cancelled = false;
    AccessibilityInfo.isReduceMotionEnabled()
      .catch(() => false)
      .then((reduced) => {
        if (cancelled) return;
        still.set(reduced);
        waiting.setActive(true);
      });
    return () => {
      cancelled = true;
    };
  }, [still, waiting]);

  const leave = (duration: number) => {
    if (leaving.current) return;
    leaving.current = true;
    begun.set(true);
    exit.set(
      withTiming(1, { duration, easing: Easing.out(Easing.quad), reduceMotion: NEVER }, (finished) => {
        'worklet';
        if (finished) runOnJS(onDone)();
      }),
    );
  };

  // A tap ends the opening. The first one has a button to get to, so there it
  // jumps ahead to the button instead. Once that is there, any tap will do:
  // nobody should have to look for the way out.
  const skip = () => {
    if (opening !== 'welcome') return leave(SKIP_MS);
    if (clock.get() >= BUTTON.to) return leave(LEAVE_MS);
    begun.set(true);
    clock.set(withSequence(NEVER, withTiming(END, linear(0.35)), withTiming(END + BREATHE_S, linear(BREATHE_S))));
  };

  const pixel = 1 / (place.scale * PixelRatio.get());
  const drawing = useDerivedValue(() => uniforms(t.value, look, place, pixel), [look, place, pixel]);
  const inPlace = useMemo(() => [{ scale: place.scale }, { translateX: place.left }], [place]);
  const flowerInPlace = useMemo(() => [{ translateX: place.x }, { translateY: place.y }], [place]);
  const plainFlower = useMemo(() => (effect ? null : flowerPath(136)), [effect]);
  const plainOpacity = useDerivedValue(() => part(t.value, 1.7, 2.3));

  const overlayStyle = useAnimatedStyle(() => ({ opacity: 1 - exit.value }));
  const buttonStyle = useAnimatedStyle(() => {
    const k = outCubic(part(t.value, BUTTON.from, BUTTON.to));
    return { opacity: k, transform: [{ translateY: (1 - k) * 10 }] };
  });

  // Once it has come, the button is an ordinary view, drawn by React. Reanimated
  // can lose an update that meets a React commit. While something moves, the next
  // frame repairs that; with motion reduced there is one update and no next
  // frame, and on a busy phone the button stayed invisible.
  const [buttonThere, setButtonThere] = useState(false);
  useAnimatedReaction(
    () => opening === 'welcome' && clock.value >= BUTTON.to,
    (there, before) => {
      if (there && !before) runOnJS(setButtonThere)(true);
    },
    [opening],
  );
  const buttonRow = [styles.buttonRow, { bottom: height - place.buttonY * place.scale }];
  const button = (
    <Touchable
      style={[styles.button, { backgroundColor: look.button }]}
      // Before it can be seen, a tap there is a tap on the opening.
      onPress={() => (clock.get() < BUTTON.from ? skip() : leave(LEAVE_MS))}
      accessibilityRole="button">
      <Text style={[styles.buttonText, { color: look.onButton }]} maxFontSizeMultiplier={1.3}>
        Get started
      </Text>
    </Touchable>
  );

  return (
    <Animated.View style={[StyleSheet.absoluteFill, { backgroundColor: look.ground }, overlayStyle]}>
      <Pressable
        style={StyleSheet.absoluteFill}
        onPress={skip}
        accessibilityRole="image"
        accessibilityLabel={`${NAME.text}. ${LINE.text}.`}>
        <Canvas style={styles.fill} pointerEvents="none">
          <Group transform={inPlace}>
            {effect ? (
              <Fill>
                <Shader source={effect} uniforms={drawing} />
              </Fill>
            ) : null}
            {plainFlower ? (
              <Group transform={flowerInPlace}>
                <Path path={plainFlower} color={look.flower} opacity={plainOpacity} />
              </Group>
            ) : null}
            <Words of={NAME} pieces={LETTERS} font={nameFont} x={place.x} y={place.nameY} color={look.name} t={t} />
            <Words of={LINE} pieces={WORDS} font={lineFont} x={place.x} y={place.lineY} color={look.line} t={t} />
          </Group>
        </Canvas>
      </Pressable>
      {opening !== 'welcome' ? null : buttonThere ? (
        <View style={buttonRow} pointerEvents="box-none">
          {button}
        </View>
      ) : (
        <Animated.View style={[buttonRow, buttonStyle]} pointerEvents="box-none">
          {button}
        </Animated.View>
      )}
    </Animated.View>
  );
}

const LETTERS = [...NAME.text];
/** Each with the space after it, which it is drawn with. */
const WORDS = LINE.text.split(/(?<= )/);

type Wording = typeof NAME | typeof LINE;

/** A centred line of text that comes into focus piece by piece. */
function Words({ of, pieces, font, x, y, color, t }: {
  of: Wording;
  pieces: string[];
  font: SkFont | null;
  x: number;
  y: number;
  color: string;
  t: SharedValue<number>;
}) {
  const starts = useMemo(() => {
    if (!font) return [];
    const widths = pieces.map((p) => font.getGlyphWidths(font.getGlyphIDs(p)).reduce((a, b) => a + b, 0) + of.tracking);
    const total = widths.reduce((a, b) => a + b, 0) - of.tracking;
    return widths.map((_, i) => x - total / 2 + widths.slice(0, i).reduce((a, b) => a + b, 0));
  }, [font, of, pieces, x]);

  if (!font) return null;
  return pieces.map((text, i) => (
    <Piece key={i} of={of} text={text} i={i} n={pieces.length} font={font} x={starts[i]!} y={y} color={color} t={t} />
  ));
}

function Piece({ of, text, i, n, font, x, y, color, t }: {
  of: Wording;
  text: string;
  i: number;
  n: number;
  font: SkFont;
  x: number;
  y: number;
  color: string;
  t: SharedValue<number>;
}) {
  const { from, to, overlap, blur, rise } = of;
  const there = useDerivedValue(() => piece(part(t.value, from, to), i, n, overlap));
  const at = useDerivedValue(() => y + (1 - there.value) * rise, [y]);
  // Skia takes "no blur" to mean no filter, but not "almost none".
  const haze = useDerivedValue(() => ((1 - there.value) * blur > 0.05 ? (1 - there.value) * blur : 0));

  return (
    <SkiaText font={font} text={text} x={x} y={at} color={color} opacity={there}>
      <BlurMask blur={haze} style="normal" respectCTM />
    </SkiaText>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  buttonRow: { position: 'absolute', left: 0, right: 0, alignItems: 'center' },
  // The website's pill button.
  button: { minHeight: 52, borderRadius: 26, paddingHorizontal: 32, justifyContent: 'center' },
  buttonText: { fontFamily: 'InstrumentSans_600SemiBold', fontSize: 16, letterSpacing: -0.1, includeFontPadding: false },
});
