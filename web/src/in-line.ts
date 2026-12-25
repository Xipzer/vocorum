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
