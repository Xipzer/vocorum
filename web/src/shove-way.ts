export const STEPS = 30
/** How near the ring comes to the words before they go. */
const TOUCH = 4
/** Slowly out of rest and into it: played backwards it is the same way. */
const along = (t: number) => (t < 0.5 ? 2 * t * t : 1 - 2 * (1 - t) ** 2)

/** Where the ring and the words stand, step by step, as px from where they rest: the ring in the middle of the button,
 *  the words in their own place. It comes from behind the left edge, takes the words along from where it meets them, and
 *  as it slows into the middle they slide on, out at the right edge in the same moment. */
export function shoved(width: number, words: { left: number }, ring: number): { ring: number[]; words: number[] } {
  const way = (width + ring) / 2, out = width - words.left, touch = Math.min(TOUCH, words.left)
  const p = Math.max(0, (words.left - touch) / way), met = p < 0.5 ? Math.sqrt(p / 2) : 1 - Math.sqrt(Math.max(0, 1 - p) / 2)
  // They leave at the speed the ring has as it meets them.
  const speed = Math.min(2, (way * 4 * Math.min(met, 1 - met) * (1 - met)) / out)
  const steps = Array.from({ length: STEPS + 1 }, (_, i) => i / STEPS)
  return {
    ring: steps.map((t) => way * (along(t) - 1)),
    words: steps.map((t) => {
      if (t <= met) return 0
      const u = (t - met) / (1 - met)
      return Math.min(out, Math.max(out * (speed * u + (1 - speed) * u * u), way * along(t) + touch - words.left))
    }),
  }
}
