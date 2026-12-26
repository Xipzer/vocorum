// What did not load, read from the device itself: a question that waited for its turn on a busy line, or whose first answer
// broke off (load-wait), and each
// error about loading as it came into his view (load-error). Which place it stood in and the kind of cause: never what was
// asked for, or a word of it.

/** Why: the app got no further to the hub while the hub was in reach (`line`), or it was not (`away`), the answer was cut off
 *  (`cut`), the hub or a computer behind it broke (`hub`), or it said no (`refused`). */
export type LoadCause = 'line' | 'away' | 'cut' | 'hub' | 'refused'
/** `at`: the page's clock as the question was first asked, or the error seen. `ms`: how long was asked. `c`: how often. */
export type LoadRecord =
  | { k: 'load-wait'; at: number; s: 'line' | 'cut'; ms: number; c: number }
  | { k: 'load-error'; at: number; el: Element; s?: LoadCause; ms?: number; c?: number }

const listeners = new Set<(r: LoadRecord) => void>()
export function onLoadRecord(fn: (r: LoadRecord) => void) {
  listeners.add(fn)
  return () => { listeners.delete(fn) }
}
const tell = (r: LoadRecord) => { for (const fn of listeners) fn(r) }

// An error is drawn in the moment its question ends; one drawn later is about something else.
const SAME_MS = 1000
let last: { at: number; s: LoadCause; ms: number; c: number } | undefined
export const loadFailed = (s: LoadCause, began: number, c: number) => { const at = performance.now(); last = { at, s, ms: Math.round(at - began), c } }
export const loadWaited = (s: 'line' | 'cut', began: number, c: number) => tell({ k: 'load-wait', at: began, s, ms: Math.round(performance.now() - began), c })

/** On what says that something did not load, as its `ref`. */
export const errorSeen = (el: Element | null) => {
  if (!el) return
  const at = performance.now(), why = last && at - last.at < SAME_MS ? { s: last.s, ms: last.ms, c: last.c } : undefined
  tell({ k: 'load-error', at, el, ...why })
}
