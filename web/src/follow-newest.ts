// Whether an open thread keeps up with what comes in: yes until you scroll up
// to read something, then not until you're back at the bottom or send a
// message. The iPhone's rule is NewestFollower.swift.

/** This close to the bottom counts as at it. */
const NEAR_BOTTOM_PX = 40;

export type ScrollPlace = { scrollTop: number; scrollHeight: number; clientHeight: number };

/**
 * Whether it still follows after a scroll event. Only a move up is somebody
 * scrolling away: a tall message coming in leaves the bottom further off too.
 */
export function shouldFollowAfterScroll(followed: boolean, topBefore: number, now: ScrollPlace): boolean {
  if (now.scrollHeight - now.scrollTop - now.clientHeight <= NEAR_BOTTOM_PX) return true;
  return now.scrollTop < topBefore ? false : followed;
}
