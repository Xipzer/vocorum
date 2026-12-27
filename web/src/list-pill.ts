// Shared by mentions and unreads. On a computer both strips spring in at full
// width, mirrored: the lower one from behind the account bar, the upper one
// down from the list's top edge. Elsewhere a pill opens from its centre.

import { reducedMotion } from './motion.ts'

export const PILL_HOLD_MS = 3000
export const PILL_IN_MS = 165
export const PILL_SPRING = 'linear(0, 0.23 10%, 0.55 30%, 0.77 50%, 0.91 70%, 0.98 90%, 1)'
export const PILL_OUT_MS = 200
export const PILL_OUT_EASE = 'cubic-bezier(0.4, 0.2, 1, 1)'
// Travel includes the small gap to the dock. Peak at 50ms, roughly
// a third of the strip's own height above rest, then one small return.
export const RISE = 'linear(0, 0.55 8%, 1 16%, 1.22 23%, 1.25 28%, 1.22 34%, 1.12 42%, 1 55%, 0.96 67%, 0.99 83%, 1)'
export const RISE_MS = 215
export const RETREAT_MS = 50
export const DOCK_SETTLE_MS = 90
/** Where motion is reduced, a plain fade either way. */
export const PILL_FADE_MS = 150
/** Settle time for the header and touch list. */
export const PILL_SETTLE_MS = 220
/** An unread row come this close to the list's edge from beyond it (or in view) counts as in view:
 *  the pill goes. unmeasured: to set from Discord's trace. */
export const PILL_NEAR_PX = 8
/** So long after it comes a press goes to the row beneath it: the finger was on its way there before the pill was to be seen. */
export const PILL_THROUGH_MS = 300

const active = new WeakMap<HTMLElement, Animation>()

export function springPill(pill: HTMLElement, edge: 'top' | 'bottom', way: 'in' | 'out', desktop: boolean): Animation {
  const entering = way === 'in'
  const dock = desktop
  const fade = reducedMotion()
  const previous = active.get(pill)
  const interrupted = previous && previous.playState !== 'finished'
  const style = interrupted && getComputedStyle(pill)
  const here = fade ? { opacity: 1 } : dock ? { transform: 'translateY(0)' } : { transform: 'scale(1)', opacity: 1 }
  const away = fade ? { opacity: 0 } : dock ? { transform: edge === 'bottom' ? 'translateY(calc(100% + var(--pill-gap)))' : 'translateY(calc(-100% - var(--pill-top-gap)))' } : { transform: 'scale(0.5)', opacity: 0 }
  const start = style ? {
    ...(!fade && { transform: style.transform }),
    ...((!dock || fade) && { opacity: style.opacity }),
  } : entering ? away : here
  previous?.cancel()
  const run = pill.animate([start, entering ? here : away], {
    duration: fade ? PILL_FADE_MS : dock ? (entering ? RISE_MS : RETREAT_MS) : entering ? PILL_IN_MS : PILL_OUT_MS,
    easing: fade ? 'linear' : dock ? (entering ? RISE : 'ease-in') : entering ? PILL_SPRING : PILL_OUT_EASE,
    fill: entering ? 'none' : 'forwards',
  })
  active.set(pill, run)
  if (entering && !interrupted) {
    pill.style.pointerEvents = 'none'
    // Counted from its first picture: a busy page draws it later than it is there.
    void run.ready.catch(() => {}).then(() => setTimeout(() => pill.style.removeProperty('pointer-events'), PILL_THROUGH_MS))
  }
  return run
}
