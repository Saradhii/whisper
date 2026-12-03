// Human-readable latency for the transcript: how long a reply took, and how
// long until its first word. On a phone CPU those numbers range from a second
// to several minutes, and the user asked to see them — both to know what to
// expect and to notice when a model or a setting made things slower.
//
// Pure (no react-native import) so the formatting rules are pinned by tests.

/** Wall-clock timestamps for one assistant reply, in epoch milliseconds. */
export type ReplyTiming = {
  /** When the turn started: the user's message was sent (or retry tapped). */
  start: number;
  /** When the first visible token of the reply arrived. Absent when none did. */
  firstToken?: number;
  /** When the turn settled. */
  end: number;
  /** The user tapped stop before the model finished. */
  stopped?: boolean;
};

const ok = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n);

/**
 * Format a duration for a glance, not a stopwatch:
 *   < 10s  → one decimal   "3.1s"  (the range where tenths still matter)
 *   < 60s  → whole seconds "42s"
 *   < 1h   → "1m 2s"
 *   ≥ 1h   → "1h 3m"
 * Each tier is chosen AFTER rounding, so 9.96s reads "10s", never "10.0s", and
 * 59.6s reads "1m 0s", never "60s". Negative or non-finite input (a clock that
 * moved backwards, a corrupt file) returns '' so callers can simply omit it.
 */
export function formatDuration(ms: number): string {
  if (!ok(ms) || ms < 0) return '';
  const tenths = Math.round(ms / 100);
  if (tenths < 100) return `${(tenths / 10).toFixed(1)}s`;
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m ${s % 60}s`;
  return `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`;
}

/**
 * Time of day as "1:03 PM". Built by hand rather than with toLocaleTimeString:
 * Hermes and Node disagree on its output (and on "PM" vs "pm"), and a format
 * that changes by engine is not one a test can pin.
 */
export function formatClock(ts: number, date: Date = new Date(ts)): string {
  if (!ok(ts)) return '';
  const h = date.getHours();
  const m = date.getMinutes();
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}:${m < 10 ? '0' : ''}${m} ${h < 12 ? 'AM' : 'PM'}`;
}

/**
 * The meta line under an assistant reply:
 *   "1:04 PM · 12.4s · first word 3.1s"
 *   "1:04 PM · 4.0s · stopped"
 * The time of day is when the reply finished. "first word" is left out when no
 * token arrived, and when it would just repeat the total (a one-flush reply).
 */
export function replyMeta(t: Partial<ReplyTiming> | undefined): string {
  if (!t || !ok(t.start) || !ok(t.end)) return '';
  const parts = [formatClock(t.end)];
  const total = formatDuration(t.end - t.start);
  if (total) parts.push(total);
  if (ok(t.firstToken)) {
    const first = formatDuration(t.firstToken - t.start);
    if (first && first !== total) parts.push(`first word ${first}`);
  }
  if (t.stopped) parts.push('stopped');
  return parts.join(' · ');
}

/** The live counter while a reply is in progress: same rules, from `start`. */
export function elapsedLabel(start: number, now: number): string {
  return formatDuration(Math.max(0, now - start));
}
