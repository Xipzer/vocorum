// What a card standing on the foot of a phone's screen does under a finger, the same for every one that is
// moved from here. It follows the finger down (gesture.ts drawerPull); let go past a quarter of its height,
// or thrown, it goes the rest of the way, the sooner the less is left; else it comes back. The dim behind it
// and the card beneath go by the same value on the same clock, so nothing is left to jump at the end. Caught
// on its way back it is the finger's again. With motion reduced it is gone, or back, at once.

import { completesSwipe, drawerPull } from './gesture.ts'
import type { Clock } from './motion.ts'
import { motion } from './text.ts'

// The whole of Discord's sheet gone in 217 ms, let go near its top (his film of 12 Dec).
const OUT = 217, SHORTEST = 120, BACK = 250, EASE = 'cubic-bezier(0.32, 0.72, 0, 1)'
const RETURN = 'sheet-return'

/** What is dark behind a card: an element, or a part of one that only the stylesheet draws. */
export type Dim = { el: Element; part?: '::before' }

export function pullsAway(el: HTMLElement, sheet: {
  /** Asked as a finger comes down: is it this card's? */
  may: () => boolean
  /** How far down is far enough, of its height, and the least travel, in px, of a throw. */
  past?: number
  flick?: number
  dim?: () => Dim | null
  /** What else moves with it: `away`, how much of its way it is off (0 to 1); null: let go, back on `clock`. */
  along?: (away: number | null, clock?: Clock) => void
  /** Let go, and going. */
  goes?: (clock: Clock) => void
  /** Out of sight. */
  gone: () => void
}): () => void {
  let going = false, shade: Animation | undefined
  const fade = (from: number, to: number, timing: KeyframeAnimationOptions) => {
    const dim = sheet.dim?.()
    return dim?.el.animate([{ opacity: from }, { opacity: to }], { fill: 'forwards', ...timing, ...(dim.part && { pseudoElement: dim.part }) })
  }
  return drawerPull(el, () => !going && sheet.may() ? {
    returning: el.getAnimations().find((a) => a.id === RETURN),
    move(dy) {
      if (motion() === 'auto') return
      const away = Math.min(1, dy / (el.offsetHeight || 1))
      el.style.transform = `translateY(${dy}px)`
      if (!shade) (shade = fade(1, 0, { duration: 1000 }))?.pause()
      if (shade) shade.currentTime = away * 1000
      sheet.along?.(away)
    },
    end(dy, velocity, cancelled) {
      el.style.transform = ''
      shade?.cancel()
      shade = undefined
      if (!dy || !el.isConnected) return
      const h = el.offsetHeight || 1, away = Math.min(1, dy / h)
      going = completesSwipe(cancelled, velocity, away > (sheet.past ?? 1 / 4), dy > (sheet.flick ?? 0))
      const clock = { ms: motion() === 'auto' ? 0 : going ? Math.max(SHORTEST, OUT * (1 - away)) : BACK, ease: EASE }
      const timing = { duration: clock.ms, easing: clock.ease, fill: 'forwards' as const }
      const run = el.animate([{ transform: `translateY(${dy}px)` }, { transform: `translateY(${going ? h : 0}px)` }], timing)
      const light = fade(1 - away, going ? 0 : 1, timing)
      if (going) sheet.goes?.(clock)
      else {
        run.id = RETURN
        sheet.along?.(null, clock)
      }
      void run.finished.then(() => {
        if (going) return sheet.gone()
        run.cancel()
        light?.cancel()
      }, () => light?.cancel())
    },
  } : null)
}
