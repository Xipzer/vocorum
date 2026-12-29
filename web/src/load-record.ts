// What did not load, read from the device itself: a question that waited for its turn on a busy line, or whose first answer
// broke off (load-wait), and each
// error about loading as it came into his view (load-error), and each time without the hub's events (line-gap). Which place it stood in and the kind of cause: never what was
// asked for, or a word of it.

/** Why: the app got no further to the hub while the hub was in reach (`line`), or it was not (`away`), the answer was cut off
 *  (`cut`), the hub or a computer behind it broke (`hub`), or it said no (`refused`). */
export type LoadCause = 'line' | 'away' | 'cut' | 'hub' | 'refused'
/** `at`: the page's clock as the question was first asked, or the error seen. `ms`: how long was asked. `c`: how often. */
export type LoadRecord =
  | { k: 'load-wait'; at: number; s: 'line' | 'cut'; ms: number; c: number }
  | { k: 'load-error'; at: number; el: Element; s?: LoadCause; ms?: number; c?: number }
  | { k: 'line-gap'; at: number; s: GapState; ms: number; took: Gap }
/** A time without the hub's events (line-back.ts), from the page's side: ms until the hub first answered anything (`answer`),
 *  how many questions went out for that (`asked`), how long the notice said that the hub is out of reach (`pill`), and how
 *  much of that after the hub had answered (`untrue`). */
export const GAP_STEPS = ['answer', 'asked', 'pill', 'untrue'] as const
export type Gap = Record<(typeof GAP_STEPS)[number], number>
/** `left`: he was not in the app all the while. `never`: the page had none of the events since it was opened, and still has none. */
export type GapState = 'seen' | 'left' | 'never'

const listeners = new Set<(r: LoadRecord) => void>()
export function onLoadRecord(fn: (r: LoadRecord) => void) {
  listeners.add(fn)
  return () => { listeners.delete(fn) }
}
const tell = (r: LoadRecord) => { for (const fn of listeners) fn(r) }

export const tellGap = (at: number, s: GapState, ms: number, took: Gap) =>
  tell({ k: 'line-gap', at, s, ms: Math.round(ms), took: Object.fromEntries(Object.entries(took).map(([step, n]) => [step, Math.round(n)])) as Gap })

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
