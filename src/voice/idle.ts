// Frees something large once it has not been used for a while. The voice and the
// speech recogniser are for a moment's use but take hundreds of megabytes, and
// without this one spoken reply kept them in memory for as long as the app ran.
//
// The timer is a native one where there is one: React Native's own stand still
// while the app is off screen, which is when the memory is needed most.
import { clearBackgroundTimer, setBackgroundTimer } from '@/src/engine/keepAlive';

const fallback = new Map<string, ReturnType<typeof setTimeout>>();

function clear(id: string): void {
  clearBackgroundTimer(id);
  clearTimeout(fallback.get(id));
  fallback.delete(id);
}

export type Idle = {
  /** It is being used, for as long as it takes. */
  busy(): void;
  /** That was it for now. `inMs`: when the use is really over, if that is later. */
  done(inMs?: number): void;
};

export function whenIdle(id: string, ms: number, free: () => void): Idle {
  return {
    busy: () => clear(id),
    done(inMs = 0) {
      clear(id);
      if (!setBackgroundTimer(id, inMs + ms, free)) fallback.set(id, setTimeout(free, inMs + ms));
    },
  };
}
