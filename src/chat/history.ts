// How the menu tells chats apart by time: a heading per stretch of time, and a
// short word beside each. Calendar days, not hours: "yesterday" is about dates.
import { formatClock } from './timing';

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** Midnights between then and now. Rounded, because a day can have 23 or 25 hours. */
function daysAgo(at: number, now: Date): number {
  const then = new Date(at);
  const midnight = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  return Math.round((midnight(now) - midnight(then)) / 86_400_000);
}

/** Today by the clock, this week by the day, then by the date. */
export function when(at: number, now: Date): string {
  const ago = daysAgo(at, now);
  const then = new Date(at);
  if (ago <= 0) return formatClock(at);
  if (ago < 7) return DAYS[then.getDay()]!;
  const date = `${then.getDate()} ${MONTHS[then.getMonth()]}`;
  return then.getFullYear() === now.getFullYear() ? date : `${date} ${then.getFullYear()}`;
}

/** Newest first goes in, newest first comes out, under the headings that have anything. */
export function byDay<T extends { updatedAt: number }>(chats: readonly T[], now: Date): { title: string; data: T[] }[] {
  const sections = [
    { title: 'Today', data: [] as T[] },
    { title: 'Yesterday', data: [] as T[] },
    { title: 'Earlier', data: [] as T[] },
  ];
  for (const chat of chats) sections[Math.min(2, Math.max(0, daysAgo(chat.updatedAt, now)))]!.data.push(chat);
  return sections.filter((s) => s.data.length > 0);
}
