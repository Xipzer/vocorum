// Whether somebody is at this window. Hidden, behind another program, behind a locked screen, or without a touch, a press, the
// wheel or a key for five minutes (Discord's idle), nobody is: the hub is told (notify.ts), so alerts go to a phone, and what
// comes in the open chat is not read by a computer that stands there alone.

const IDLE_MS = 5 * 60_000

let idle = false, timer: ReturnType<typeof setTimeout> | undefined
// Since when nobody has been here.
let since: number | undefined
const listeners = new Set<(away?: number) => void>()

export const attended = () => !idle && document.visibilityState === 'visible' && document.hasFocus()
export const idling = () => idle

/** Each time somebody is back: how long nobody was here, in ms. And with nothing, as the last hand is five minutes ago. */
export function onAttended(f: (away?: number) => void): () => void {
  listeners.add(f)
  return () => void listeners.delete(f)
}

const look = () => {
  if (!attended()) return void (since ??= Date.now() - (idle ? IDLE_MS : 0))
  if (since === undefined) return
  const away = Date.now() - since
  since = undefined
  for (const f of listeners) f(away)
}

let told = () => {}
const begins = () => {
  clearTimeout(timer)
  idle = false
  timer = setTimeout(() => {
    idle = true
    look()
    told()
    for (const f of listeners) f()
  }, IDLE_MS)
}

/** His hand is on it: the five minutes begin anew. */
export function handHere() {
  const was = idle
  begins()
  if (was) told()
  look()
}

/** `tell`: hears that nobody is here any more after five minutes, and that a hand is. */
export function watchIdle(tell: () => void) {
  told = tell
  begins()
  return () => { told = () => {}; clearTimeout(timer) }
}

/** After so long a while he does not know any more where he had been. */
export const LONG_AWAY_MS = IDLE_MS

// That he turns to it is as good as a hand on it: a phone that lay in his pocket for an hour is in his hand again.
const turned = () => {
  if (idle && document.visibilityState === 'visible' && document.hasFocus()) begins()
  look()
}
if (typeof window !== 'undefined') {
  for (const e of ['focus', 'blur']) window.addEventListener(e, turned)
  document.addEventListener('visibilitychange', turned)
}
