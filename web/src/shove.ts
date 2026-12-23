import { motionAt, reducedMotion } from './motion.ts'
import { shoved, STEPS } from './shove-way.ts'

/** The one movement, from the words in the button to the ring in it; it runs back the same way. Reduced motion: the one
 *  fades as the other comes. */
export function shove(button: HTMLElement, words: HTMLElement, ring: HTMLElement): Animation[] {
  if (reducedMotion()) {
    const timing = { duration: 150, fill: 'both' } as const
    return [words.animate({ opacity: [1, 0] }, timing), ring.animate({ opacity: [0, 1] }, timing)]
  }
  const at = shoved(button.clientWidth, { left: words.offsetLeft }, ring.offsetWidth)
  const timing = { duration: motionAt(button, '--draw', '--ease-out').ms, fill: 'both' } as const
  const x = (px: number) => ({ transform: `translateX(${Math.round(px * 100) / 100}px)` })
  return [
    // Out, they are gone: a button that gets wider with the window turned shows nothing of them.
    words.animate(at.words.map((px, i) => ({ ...x(px), opacity: i === STEPS ? 0 : 1 })), timing),
    ring.animate(at.ring.map(x), timing),
  ]
}
