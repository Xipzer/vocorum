// Reduce motion: on, the app moves as little as the system's reduced-motion setting makes it,
// whatever the system says; off, it follows the system. Kept on this device. The app's own
// checks ask matchMedia('(prefers-reduced-motion: reduce)'), so that answer follows the switch
// too, and the stylesheet stops what its own media queries would not (html[data-motion]).

const KEY = 'reduce-motion'
const QUERY = '(prefers-reduced-motion: reduce)'
const listeners = new Set<() => void>()

export const reduceMotionChosen = () => localStorage.getItem(KEY) === 'on'

export function setReduceMotion(on: boolean) {
  if (on) localStorage.setItem(KEY, 'on')
  else localStorage.removeItem(KEY)
  apply()
  for (const l of listeners) l()
}

function apply() {
  if (reduceMotionChosen()) document.documentElement.dataset['motion'] = 'reduce'
  else delete document.documentElement.dataset['motion']
}

if (typeof window !== 'undefined' && window.matchMedia) {
  const real = window.matchMedia.bind(window)
  window.matchMedia = (query: string) => {
    const list = real(query)
    if (query.replace(/\s+/g, '') !== QUERY.replace(/\s+/g, '') || !reduceMotionChosen()) return list
    // Chosen on: it matches, and a change of the switch is told to whoever listens.
    return new Proxy(list, {
      get(target, prop) {
        if (prop === 'matches') return true
        const value = Reflect.get(target, prop, target) as unknown
        return typeof value === 'function' ? (value as (...a: unknown[]) => unknown).bind(target) : value
      },
    })
  }
  apply()
}

/** Tells `l` when the switch changes; returns the unsubscribe. */
export function onReduceMotion(l: () => void) {
  listeners.add(l)
  return () => void listeners.delete(l)
}

// A phone's drawers (the + and emoji drawers, the box riding over them) come and go on one motion:
// --sheet-move, --sheet-out and --sheet-ease (styles/01-tokens-base.css); its pop-up sheets (action
// sheets, the message sheet, the hold preview) on their own, about twice as fast: --popsheet-*.
// Code that moves a sheet itself, or waits for one to finish, reads them here, so a sheet drawn by
// a script and one drawn by the stylesheet keep the same clock.
const token = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim()
const ms = (value: string, fallback: number) => {
  const n = parseFloat(value)
  if (!Number.isFinite(n)) return fallback
  return /\ds$/.test(value) && !value.endsWith('ms') ? n * 1000 : n
}
export const sheetMotion = () => ({
  move: ms(token('--sheet-move'), 440),
  out: ms(token('--sheet-out'), 440),
  ease: token('--sheet-ease') || 'cubic-bezier(0.3, 0.5, 0.1, 1)',
  outEase: token('--sheet-out-ease') || 'cubic-bezier(0.3, 0.8, 0.28, 1)',
})
export const popSheetMotion = () => ({
  move: ms(token('--popsheet-in'), 360),
  out: ms(token('--popsheet-out'), 160),
  ease: token('--popsheet-in-ease') || 'cubic-bezier(0.3, 1.2, 0.35, 1)',
  outEase: token('--popsheet-out-ease') || 'ease-in',
})

/** How long something moves and on what curve, for what must move in step with it. */
export type Clock = { ms: number; ease: string }

/** A motion the stylesheet gives `el` in two of its custom properties, a length and a curve, for a
 *  script that runs it: no length where motion is reduced, as the stylesheet's own would have. */
export function motionAt(el: Element, length: string, curve: string): Clock {
  const style = getComputedStyle(el)
  const reduced = window.matchMedia(QUERY).matches
  return { ms: reduced ? 0 : ms(style.getPropertyValue(length).trim(), 0), ease: style.getPropertyValue(curve).trim() || 'ease' }
}

/** Once what now moves `el`, or anything in it, has come to its end, however late a busy page let it begin. Never a timer
 *  of about its length, which on such a page cuts it short. `only` the moves asked for; the endless ones are never waited for. */
export function moved(el: Element, only: (a: Animation) => boolean = () => true): Promise<unknown> {
  return Promise.allSettled(el.getAnimations({ subtree: true }).filter((a) => only(a) && Number.isFinite(a.effect?.getComputedTiming().endTime)).map((a) => a.finished))
}

/** Puts a sheet where it rests without sliding it there: `apply` writes its place (a half height
 *  measured after it was drawn), and no transition of it or anything in it runs for that change.
 *  Only a move between two places it has stood at is slid. */
export function settleAtOnce(el: HTMLElement, apply: () => void) {
  el.dataset['atOnce'] = ''
  apply()
  // Styled now with no transitions, so dropping the mark changes nothing to transition from.
  void el.offsetHeight
  delete el.dataset['atOnce']
}
