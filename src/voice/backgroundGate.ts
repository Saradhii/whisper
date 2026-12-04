// Decides when live voice mode should pause for the app being backgrounded.
//
// OBSERVED on a real phone (2026-12-03): live mode flickered between
// "Getting ready…" and "Paused" forever. The cause, traced through the native
// source: every session start asked for the microphone permission, and Expo's
// Android PermissionsService.askForPermissions() ALWAYS calls
// Activity.requestPermissions() — even for a permission already granted
// (expo-modules-core .../permissions/PermissionsService.kt, askForPermissions →
// delegateRequestToActivity). Android shows its transparent permission activity
// for that, our activity pauses, AppState reports 'background', the session
// paused itself and abandoned the start; the activity resumed, AppState
// reported 'active', the session started again — and asked again.
//
// Two rules break the loop and keep it broken:
//   1. While the session's own permission request is in flight, AppState is
//      ignored: that "background" is the permission sheet, not the user leaving.
//   2. A background has to last `graceMs` before it pauses anything. A system
//      sheet, a notification shade pull, or a split-second app switch must not
//      tear down the mic and reload the models.

export type BackgroundGate = {
  /** Feed every AppState change. */
  change(state: string): void;
  /** Run `fn` with AppState changes ignored (e.g. a permission request). */
  shielded<T>(fn: () => Promise<T>): Promise<T>;
  dispose(): void;
};

export type GateTimers = {
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
};

export function createBackgroundGate(opts: {
  graceMs: number;
  onPause: () => void;
  onResume: () => void;
  timers?: GateTimers;
}): BackgroundGate {
  const timers: GateTimers = opts.timers ?? {
    setTimeout: (fn, ms) => setTimeout(fn, ms),
    clearTimeout: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
  };
  let pending: unknown = null;
  let paused = false;
  let shields = 0;
  let disposed = false;

  const cancelPending = () => {
    if (pending !== null) timers.clearTimeout(pending);
    pending = null;
  };

  return {
    change(state) {
      if (disposed) return;
      if (state === 'background') {
        if (shields > 0 || paused || pending !== null) return;
        pending = timers.setTimeout(() => {
          pending = null;
          if (disposed || shields > 0) return;
          paused = true;
          opts.onPause();
        }, opts.graceMs);
      } else if (state === 'active') {
        cancelPending();
        if (paused) {
          paused = false;
          opts.onResume();
        }
      }
    },
    async shielded(fn) {
      shields++;
      cancelPending();
      try {
        return await fn();
      } finally {
        shields--;
      }
    },
    dispose() {
      disposed = true;
      cancelPending();
    },
  };
}
