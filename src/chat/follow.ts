// Whether the chat keeps the newest message in view.
//
// It does until the user scrolls up to read, and again once they are back at
// the bottom or send something. A scroll event alone does not say who moved
// the list: the keyboard opening makes the view smaller, and that looks like
// having scrolled away. Taking it for that left every new message, and the
// cards that wait for an answer, below the edge of the screen.

export type Scroll = {
  /** Distance scrolled from the top. */
  y: number;
  /** Height of everything in the list. */
  content: number;
  /** Height of the part that can be seen. */
  view: number;
};

/** Closer to the end than this counts as being there. */
const NEAR = 80;

export function follows(was: boolean, before: Scroll | null, now: Scroll): boolean {
  if (now.content - now.y - now.view < NEAR) return true;
  // Only a person moves the list up while its size stays, or while a reply is
  // being added to it. Something being taken away moves it up by itself.
  const movedUp = before !== null && now.y < before.y - 1 && now.view === before.view && now.content >= before.content;
  return was && !movedUp;
}

/**
 * Go to the very end. The list's own scrollToEnd leaves out the padding below
 * the last row and works with sizes from before the latest change: the buttons
 * of a card ended up half hidden. The scroll view underneath knows better.
 */
export function scrollToEnd(list: { getScrollResponder(): unknown } | null, animated: boolean): void {
  const view = list?.getScrollResponder() as { scrollToEnd(o: { animated: boolean }): void } | null | undefined;
  view?.scrollToEnd({ animated });
}

/**
 * Is the last thing in the list in view? `last` is where it last said it was.
 *
 * That can be out of date: React Native leaves out scroll events that follow
 * each other closely. When the keyboard closes, the list moves up, and without
 * that event it seems to be beyond its end. Taking that for the end left a card
 * that came in next, and its buttons, below the edge of the screen.
 */
export const atEnd = (last: Scroll | null, content: number, view: number): boolean =>
  Math.abs(Math.max(0, content - view) - (last?.y ?? 0)) < 2;

/** How long to wait before looking whether the list got there, in ms. */
const LOOK_AFTER = [50, 150, 400, 1000, 2500];

/**
 * Goes to the end and makes sure of it. React Native runs scroll commands
 * before it puts waiting rows on the screen, so on a busy phone the list goes
 * to where the end was, and a reply that comes in one piece stays hidden.
 */
export function endKeeper(go: () => void, done: () => boolean) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const look = (n: number) => {
    if (n >= LOOK_AFTER.length) return;
    timer = setTimeout(() => {
      if (done()) return;
      go();
      look(n + 1);
    }, LOOK_AFTER[n]);
  };
  const stop = () => clearTimeout(timer);
  return {
    toEnd() {
      stop();
      go();
      look(0);
    },
    stop,
  };
}
