// What a card standing on the foot of a phone's screen does under a finger, the same for every one that is
// moved from here. It follows the finger down (gesture.ts drawerPull); let go past a quarter of its height
// (a low one: 80 px or half of it, so a menu of one row is not put away by a finger that slipped), or thrown,
// it goes the rest of the way, the sooner the less is left; else it comes back. The dim behind it
// and the card beneath go by the same value on the same clock, so nothing is left to jump at the end. Caught
// on its way in or back it is the finger's, from where it is. With motion reduced it follows the finger the
// same, and is gone, or back, at once. A card with more than one height says which it comes to rest at.

import { completesSwipe, drawerPull, goes } from './gesture.ts'
import { asSeen, type Clock } from './motion.ts'
import { takenOff } from './taken-off.ts'
import { motion } from './text.ts'

const SURE = 80
// The whole of Discord's sheet gone in 217 ms, let go near its top.
const OUT = 217, SHORTEST = 120, BACK = 250, EASE = 'cubic-bezier(0.32, 0.72, 0, 1)'
const RETURN = 'sheet-return', GO = 'sheet-go'
/** A sheet's way to another height, that of what it shows next (Sheet.tsx): in `translate`, over whatever else moves it. */
export const HEIGHT = 'sheet-height'

/** What is dark behind a card: an element, or a part of one that only the stylesheet draws. */
export type Dim = { el: Element; part?: '::before' }

/** Ends what moves `el` itself up or down, all of it (its way in or back, to another height, and the stylesheet's step between its
 *  two heights), and says how far off its place he saw it at that moment, px (above it: less than 0). A page drawn on its way in
 *  from the side goes on to that side's place meanwhile (pageDrawn, nav-slide.ts). */
function stopped(el: HTMLElement): number {
  const step = (a: Animation) => a.id === HEIGHT || ('transitionProperty' in a && a.transitionProperty === 'translate')
  const way = el.getAnimations().filter((a) => step(a) || (a.effect instanceof KeyframeEffect && a.effect.getKeyframes().some((k) => 'transform' in k)))
  if (!way.length) return 0
  const top = () => el.getBoundingClientRect().top, seen = asSeen(el, top)
  for (const a of way) a.cancel()
  return seen - top()
}

export type Card = {
  /** Asked as a finger comes down on `at`: is it this card's? */
  may: (at: Element) => boolean
  /** How far up it can be drawn from where it stands, in px. */
  rise?: (at: Element) => number
  /** The finger has it, and it has not moved yet. */
  takes?: (event?: Event) => void
  /** How much of its height shows, where that is not all of it. */
  shows?: () => number
  /** How far down is far enough, of what shows of it, and the least travel, in px, of a throw. */
  past?: number
  flick?: number
  /** How long the whole of its way out takes, in ms. */
  out?: () => number
  dim?: () => Dim | null
  /** The layer it lies on: once the card goes, a finger beside it is the page's. */
  layer?: () => HTMLElement | null
  /** What else moves with it: `away`, how much of its way it is off (0 to 1; under 0, drawn up); null: let go, back on `clock`. */
  along?: (away: number | null, clock?: Clock) => void
  /** Let go here, it comes to rest at another of its heights: told, it is laid out there, on the clock it gives back. `own`: how
   *  far the finger itself drew it, without what was still to go as it was caught. */
  rests?: (dy: number, velocity: number, own: number) => Clock | undefined
  /** Let go, and going. */
  goes?: (clock: Clock) => void
  /** At rest again, and the finger has let go. */
  rested?: () => void
  /** Out of sight. */
  gone: () => void
  /** Not closed after all: it comes back up. */
  stays?: () => void
  /** What opened it, pressed until it is gone (layers.ts). */
  waits?: () => (gone: boolean) => void
  /** What the lift did, for the record (perf.ts released). */
  did?: (out: 'closed' | 'rests' | 'back' | 'cut', dy: number, last?: { v: number; gap: number; moves: number }) => void
}

/** The card itself, for whatever draws it: a finger (pullsAway), or a pen or a mouse (Sheet.tsx). */
export function cardMove(el: HTMLElement, card: Card) {
  const root = document.documentElement
  let going = false, has = false, shade: Animation | undefined, from = 0, held = 0, free = () => {}
  const height = () => card.shows?.() || el.offsetHeight || 1
  const fade = (from: number, to: number, timing: KeyframeAnimationOptions) => {
    const dim = card.dim?.()
    return dim?.el.animate([{ opacity: from }, { opacity: to }], { fill: 'forwards', ...timing, ...(dim.part && { pseudoElement: dim.part }) })
  }
  const by = {
    may: (at: Element) => !going && card.may(at),
    rise: (at: Element) => card.rise?.(at) ?? 0,
    stops: () => (el.getAnimations().some((a) => a.id === RETURN) ? () => (held = stopped(el)) : undefined),
    move(pulled: number, first: boolean, event?: Event) {
      if (first) {
        card.takes?.(event)
        from = stopped(el)
      }
      // What stands over it and is no part of it goes meanwhile (the connection's pill).
      has = true
      root.dataset['pulled'] = ''
      const dy = from + pulled, away = Math.min(1, dy / height())
      el.style.transform = `translateY(${dy}px)`
      if (!shade) (shade = fade(1, 0, { duration: 1000 }))?.pause()
      if (shade) shade.currentTime = Math.max(0, away) * 1000
      card.along?.(away)
    },
    end(pulled: number, velocity: number, cancelled: boolean, last?: { v: number; gap: number; moves: number }) {
      const dy = from + pulled, own = pulled - held
      has = false
      from = held = 0
      el.style.transform = ''
      shade?.cancel()
      shade = undefined
      if (!dy || !el.isConnected) {
        delete root.dataset['pulled']
        card.rested?.()
        return card.along?.(null)
      }
      const h = height(), away = Math.max(0, Math.min(1, dy / h))
      const rests = cancelled ? undefined : card.rests?.(dy, velocity, own)
      going = !rests && completesSwipe(cancelled, velocity, own > 0 && dy > Math.max(h * (card.past ?? 1 / 4), Math.min(SURE, h / 2)), own > (card.flick ?? 0))
      const clock = rests ?? { ms: motion() === 'auto' ? 0 : going ? Math.max(SHORTEST, (card.out?.() ?? OUT) * (1 - away)) : BACK, ease: EASE }
      const timing = { duration: clock.ms, easing: clock.ease, fill: 'forwards' as const }
      const run = el.animate([{ transform: `translateY(${dy}px)` }, { transform: `translateY(${going ? h : 0}px)` }], timing)
      const light = fade(1 - away, going ? 0 : 1, timing)
      run.id = going ? GO : RETURN
      card.did?.(going ? 'closed' : rests ? 'rests' : cancelled ? 'cut' : 'back', dy, last)
      if (going) {
        card.goes?.(clock)
        free = goes(card.layer?.() ?? el, el)
      } else card.along?.(null, clock)
      const served = going ? card.waits?.() : undefined
      const rest = () => { run.cancel(); light?.cancel() }
      void run.finished.then(() => {
        delete root.dataset['pulled']
        if (!going) return rest(), card.rested?.()
        card.gone()
        takenOff(() => !el.isConnected, () => {
          going = false
          free()
          served?.(false)
          card.stays?.()
          by.end(h, 0, true)
          rest()
        }, () => served?.(true))
      }, () => {
        light?.cancel()
        // Caught again on its way it is the finger's still; gone by itself from there, nobody's.
        if (!has) delete root.dataset['pulled']
      })
    },
  }
  return by
}

/** `card` follows a finger that comes down on it. */
export function pullsAway(el: HTMLElement, card: Card | ReturnType<typeof cardMove>): () => void {
  const by = 'end' in card ? card : cardMove(el, card)
  return drawerPull(el, (at) => by.may(at) ? {
    rise: by.rise(at),
    stops: by.stops(),
    move: (dy, event, first) => by.move(dy, first, event),
    end: by.end,
  } : null)
}
