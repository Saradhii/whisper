// For a window that slides or fades in: makes sure that it is there once the
// animation is over. Give `onArrived` to the end of the animation, and `mark`
// to a view in the window.
//
// Reanimated stops drawing when React commits a change, until Android reports
// that change as shown, and that report can fail to come: then nothing moves
// until React changes something again (react-native-reanimated issue 11340).
// In smoke test 53246770025 the menu was open and stayed just off the screen,
// which looks like this; what set it off there is not known, and it could not
// be made to happen again. A React commit draws everything where it should be,
// so this makes one.
import { useCallback, useState } from 'react';

export function useArrival(): { mark: string; onArrived: () => void } {
  const [times, setTimes] = useState(0);
  const onArrived = useCallback(() => setTimes((n) => n + 1), []);
  return { mark: `arrived-${times}`, onArrived };
}
