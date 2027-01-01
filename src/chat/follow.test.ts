import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { atEnd, endKeeper, follows, type Scroll } from './follow';

const s = (y: number, content: number, view: number): Scroll => ({ y, content, view });
/** Feeds events through, starting at the bottom. */
const run = (...events: Scroll[]) =>
  events.reduce<[boolean, Scroll | null]>(([was, before], now) => [follows(was, before, now), now], [true, null])[0];

describe('following the newest message', () => {
  it('goes on when the keyboard opens and closes', () => {
    expect(run(s(400, 1000, 600), s(400, 1000, 250))).toBe(true);
    expect(run(s(400, 1000, 600), s(400, 1000, 250), s(400, 1000, 600))).toBe(true);
  });

  it('goes on when a message is added', () => expect(run(s(400, 1000, 600), s(400, 1300, 600))).toBe(true));

  it('goes on when the waiting row is taken away', () =>
    expect(run(s(900, 1500, 600), s(700, 1400, 600))).toBe(true));

  it('stops when the user scrolls up, also while a reply is written', () => {
    expect(run(s(400, 1000, 600), s(250, 1000, 600))).toBe(false);
    expect(run(s(400, 1000, 600), s(250, 1040, 600), s(250, 1100, 600))).toBe(false);
  });

  it('starts again at the bottom', () =>
    expect(run(s(400, 1000, 600), s(100, 1000, 600), s(390, 1000, 600))).toBe(true));

  it('does not start again half way down', () =>
    expect(run(s(900, 1500, 600), s(100, 1500, 600), s(500, 1500, 600))).toBe(false));
});

describe('getting to the end', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  /** A list that shows a new row only after `slowMs`; until then its end is the old one. */
  const list = (slowMs: number) => {
    const view = 600;
    const content = 1100;
    let shown = 1000;
    let last: Scroll = s(400, shown, view);
    let moves = 0;
    setTimeout(() => (shown = content), slowMs);
    const keeper = endKeeper(
      () => {
        moves++;
        last = s(shown - view, shown, view);
      },
      () => atEnd(last, content, view),
    );
    return { keeper, y: () => last.y, moves: () => moves };
  };

  it('tries again when the new row was not on the screen yet', () => {
    const l = list(300);
    l.keeper.toEnd();
    expect(l.y()).toBe(400);
    vi.runAllTimers();
    expect(l.y()).toBe(500);
  });

  it('leaves the list alone once it is there', () => {
    const l = list(0);
    vi.advanceTimersByTime(1);
    l.keeper.toEnd();
    vi.runAllTimers();
    expect(l.moves()).toBe(1);
  });

  it('gives up in the end, and when told to', () => {
    const never = list(1e9);
    never.keeper.toEnd();
    vi.advanceTimersByTime(60_000);
    expect(never.moves()).toBe(6);
    const stopped = list(300);
    stopped.keeper.toEnd();
    stopped.keeper.stop();
    vi.advanceTimersByTime(60_000);
    expect(stopped.moves()).toBe(1);
  });

  it('does not believe a place beyond the end', () => {
    // The keyboard (300) closed, and the event that said so was left out. Then
    // a card of 150 came in: counted from the old place, it is in view.
    const keyboardOpen = s(700, 1000, 300);
    expect(atEnd(keyboardOpen, 1150, 600)).toBe(false);
    expect(atEnd(s(550, 1150, 600), 1150, 600)).toBe(true);
  });

  it('knows a list that fits on the screen has no end to go to', () => expect(atEnd(null, 300, 600)).toBe(true));
});
