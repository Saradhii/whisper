// The website's shape and motion (styles/tokens.css there).
import { Easing } from 'react-native-reanimated';

export const radius = { sm: 8, md: 12, lg: 18, xl: 26, pill: 999 } as const;

/** quick: a press. base: something arrives or leaves. slow: something large settles. */
export const duration = { quick: 180, base: 360, slow: 900 } as const;
export const easeOut = Easing.bezier(0.22, 1, 0.36, 1);
export const easeInOut = Easing.bezier(0.65, 0, 0.35, 1);
/** One turn of the flower while Whisper works. */
export const TURN_MS = 6000;
