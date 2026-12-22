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
