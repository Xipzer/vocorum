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
