// What he meets as he scrolls up, read from the device itself: how long the V stood in his view in the room of messages
// still to come, and how older messages went in. Numbers only: never which chat, or a word of it.

/** `at`: the page's clock. `ms` of a wait: how long the V was in view. `ms` of a landing: how long until the list moved
 *  again, none if not within MOVE_MS. `c`: how many messages went in. `s`: where the V stood, or whether the list was
 *  resting or its glide was ended at its top for them. */
export type HistoryRecord =
  | { k: 'history-wait'; at: number; s: 'top' | 'gap'; ms: number }
  | { k: 'history-landing'; at: number; s: 'edge' | 'rest'; c: number; ms?: number }
const MOVE_MS = 5000
// The V is drawn only after a moment (outlines.css): in view for less, he saw none.
const DRAWN_MS = 200

const listeners = new Set<(r: HistoryRecord) => void>()
export function onHistory(fn: (r: HistoryRecord) => void) {
  listeners.add(fn)
  return () => { listeners.delete(fn) }
}
const tell = (r: HistoryRecord) => { for (const fn of listeners) fn(r) }

/** The room with the V came into his view: returns what to call as it leaves it. */
export function waitSeen(s: 'top' | 'gap') {
  const at = performance.now()
  // With the app put away he waits for nothing.
  let away = 0, left = document.visibilityState === 'hidden' ? at : undefined
  const turned = () => {
    if (document.visibilityState === 'hidden') left ??= performance.now()
    else if (left !== undefined) { away += performance.now() - left; left = undefined }
  }
  document.addEventListener('visibilitychange', turned)
  let told = false
  return () => {
    if (told) return
    told = true
    document.removeEventListener('visibilitychange', turned)
    const ms = Math.round((left ?? performance.now()) - at - away) - DRAWN_MS
    if (ms > 0) tell({ k: 'history-wait', at, s, ms })
  }
}

let landing: { el: HTMLElement; top: number; at: number; s: 'edge' | 'rest'; c: number; over: number } | undefined
function over(ms?: number) {
  const was = landing
  if (!was) return
  landing = undefined
  window.clearTimeout(was.over)
  tell({ k: 'history-landing', at: was.at, s: was.s, c: was.c, ...(ms !== undefined && { ms }) })
}
/** `c` older messages went in, and the list stands in its place. */
export function historyLanded(el: HTMLElement, s: 'edge' | 'rest', c: number) {
  over()
  if (c > 0) landing = { el, top: el.scrollTop, at: performance.now(), s, c, over: window.setTimeout(() => over(), MOVE_MS) }
}
/** The list has scrolled. A few px are its own rows finding their height. */
export function historyMoved(el: HTMLElement) {
  if (landing?.el !== el || Math.abs(el.scrollTop - landing.top) <= 8) return
  const ms = Math.round(performance.now() - landing.at)
  // The timer stands still while the app is put away.
  over(ms > MOVE_MS ? undefined : ms)
}
