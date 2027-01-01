// The font files the root layout loads. Not on Android: see fonts.android.ts.
import { GeistMono_400Regular } from '@expo-google-fonts/geist-mono/400Regular';
import { InstrumentSans_400Regular } from '@expo-google-fonts/instrument-sans/400Regular';
import { InstrumentSans_400Regular_Italic } from '@expo-google-fonts/instrument-sans/400Regular_Italic';
import { InstrumentSans_500Medium } from '@expo-google-fonts/instrument-sans/500Medium';
import { InstrumentSans_600SemiBold } from '@expo-google-fonts/instrument-sans/600SemiBold';

export const FONTS = {
  InstrumentSans_400Regular,
  InstrumentSans_400Regular_Italic,
  InstrumentSans_500Medium,
  InstrumentSans_600SemiBold,
  GeistMono_400Regular,
  WhisperIcons: require('@/assets/WhisperIcons.otf') as number,
};
