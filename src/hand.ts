// A person's hand on a window of the app: a touch, a press, the wheel, a key or a recording that runs. The window's focus
// message says how many seconds ago the last one was (`hand`; null: none yet), and while one stays on it no more often than this.
export const HAND_EVERY_MS = 20_000

/** Until when a hand may have been on the window that says so, on the clock of `now`: one that came soon after the last it
 *  told is not told yet. A page from before says nothing of hands, so that it speaks at all counts as one. */
export function handUntil(said: unknown, now: number): number {
  if (said === null) return -Infinity
  if (typeof said !== 'number') return now
  const ago = Math.max(0, said * 1000)
  return now - ago + (ago < HAND_EVERY_MS ? HAND_EVERY_MS : 0)
}
