// For a window that slides or fades in: makes sure that it is there once the
// animation is over. Give `onArrived` to the end of the animation, and `mark`
// to a view in the window.
//
// Reanimated holds back what it draws from the moment React commits a change
// until Android reports that change as shown. A change that alters nothing on
// screen is never reported, and if one comes as the window opens, the animation
// runs to its end without being drawn: the menu stayed just off the screen
// until something else changed (smoke test 53246770025). Any React commit that
// does change a view brings everything up to date, so this makes one.
import { useCallback, useState } from 'react';

export function useArrival(): { mark: string; onArrived: () => void } {
  const [times, setTimes] = useState(0);
  const onArrived = useCallback(() => setTimes((n) => n + 1), []);
  return { mark: `arrived-${times}`, onArrived };
}
