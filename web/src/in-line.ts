// Runs `then` once what already waits in the page's line has run (events of the hub that came close behind each
// other), in a task of its own: no frame and no clock is waited for, and a hidden window does it too.

const port = typeof MessageChannel === 'undefined' ? null : new MessageChannel()
let waiting: Array<() => void> = []
if (port)
  port.port1.onmessage = () => {
    const ready = waiting
    waiting = []
    for (const then of ready) then()
  }

export function afterThoseInLine(then: () => void) {
  if (!port) return queueMicrotask(then)
  waiting.push(then)
  if (waiting.length === 1) port.port2.postMessage(0)
}

// What is told is drawn at once and shown with the next picture. A page that is behind has not shown the one before by the time
// more comes (a weak computer while fifty write): drawn again for each message, it had ever less time left to show any of them. So
// there what comes meanwhile waits for that picture, and all of it goes into the next one. Nowhere else does anything wait.
const BEHIND_MS = 24
/** A window that is covered gets no pictures at all. */
const NO_PICTURE_MS = 250
let drawnAt: number | undefined, next: (() => void) | undefined
/** Said as something that came from the hub is about to be drawn. */
export function draws() {
  if (drawnAt !== undefined || typeof requestAnimationFrame === 'undefined' || document.hidden) return
  const mine = drawnAt = performance.now()
  const shown = () => {
    if (drawnAt !== mine) return
    drawnAt = undefined
    const then = next
    next = undefined
    then?.()
  }
  requestAnimationFrame(() => afterThoseInLine(shown))
  setTimeout(shown, NO_PICTURE_MS)
}
/** Whether what was drawn last should have been shown by now. */
export const behind = () => drawnAt !== undefined && performance.now() - drawnAt > BEHIND_MS
/** Runs `then` once it is. */
export const onceShown = (then: () => void) => void (next = then)
