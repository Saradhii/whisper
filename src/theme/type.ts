// Type. The website's face, in its sizes, and nothing else.
//
// A weight is a font file of its own here: Android does not find "600" inside a
// family that was loaded at run time and would draw a false bold. So a style
// takes one of these faces and never a fontWeight.
import { GeistMono_400Regular } from '@expo-google-fonts/geist-mono/400Regular';
import { InstrumentSans_400Regular } from '@expo-google-fonts/instrument-sans/400Regular';
import { InstrumentSans_400Regular_Italic } from '@expo-google-fonts/instrument-sans/400Regular_Italic';
import { InstrumentSans_500Medium } from '@expo-google-fonts/instrument-sans/500Medium';
import { InstrumentSans_600SemiBold } from '@expo-google-fonts/instrument-sans/600SemiBold';
import type { TextStyle } from 'react-native';

/** Loaded by the root layout before anything is on screen. */
export const FONTS = {
  InstrumentSans_400Regular,
  InstrumentSans_400Regular_Italic,
  InstrumentSans_500Medium,
  InstrumentSans_600SemiBold,
  GeistMono_400Regular,
  WhisperIcons: require('@/assets/icons.otf') as number,
};

const face = (fontFamily: keyof typeof FONTS) => ({ fontFamily }) as const;
export const regular = face('InstrumentSans_400Regular');
export const italic = face('InstrumentSans_400Regular_Italic');
export const medium = face('InstrumentSans_500Medium');
export const semibold = face('InstrumentSans_600SemiBold');
export const mono = face('GeistMono_400Regular');
export const iconFace = face('WhisperIcons');

/** The bigger the type, the closer it is set. */
const tracked = (size: number) => ({ fontSize: size, letterSpacing: size * (size >= 22 ? -0.03 : size >= 17 ? -0.02 : -0.008) });

export const type = {
  /** One line that fills a screen. */
  hero: { ...semibold, ...tracked(31), lineHeight: 36 },
  /** The name of a screen. */
  title: { ...semibold, ...tracked(28), lineHeight: 34 },
  /** What is said in voice mode. */
  quote: { ...semibold, ...tracked(23), lineHeight: 30 },
  /** The name of a card. */
  heading: { ...semibold, ...tracked(17), lineHeight: 22 },
  /** What people read: messages. */
  body: { ...regular, ...tracked(16), lineHeight: 24 },
  /** Rows and controls. */
  row: { ...medium, ...tracked(15.5), lineHeight: 21 },
  ui: { ...medium, ...tracked(14), lineHeight: 19 },
  /** The quiet lines. */
  note: { ...regular, ...tracked(14), lineHeight: 20 },
  meta: { ...regular, ...tracked(13), lineHeight: 18 },
} satisfies Record<string, TextStyle>;
