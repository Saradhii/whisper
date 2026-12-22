import { describe, expect, it } from 'vitest';

import { follows, type Scroll } from './follow';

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
