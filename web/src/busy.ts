// What a restart or reload of the app would cut off right now: a joined call, a voice note being
// recorded, a file being uploaded, an open shell. An automatic update or a move to a new build waits while
// anything is listed here.
type Kind = 'call' | 'recording' | 'upload' | 'shell'
export const busy = new Set<Kind>()
const listeners = new Set<() => void>()
export function onBusyChange(listener: () => void) {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

// What a reload does not bring back, though it cuts off nothing listed above: an open menu or panel, a press the hub has not
// answered yet. A move to a new build while he is away waits for these too (fresh.ts).
const lost = new Set<() => boolean>()
/** `has`: whether there is any of it now. */
export const lostByReload = (has: () => boolean) => void lost.add(has)
export const reloadLoses = () => [...lost].some((has) => has())

const counts = new Map<Kind, number>()

/** One more thing of this kind is under way (two chats side by side can each be recording or
 *  uploading); the function it returns ends it, once. */
export function hold(kind: Kind): () => void {
  counts.set(kind, (counts.get(kind) ?? 0) + 1)
  busy.add(kind)
  if (counts.get(kind) === 1) for (const notify of listeners) notify()
  let held = true
  return () => {
    if (!held) return
    held = false
    const left = (counts.get(kind) ?? 1) - 1
    counts.set(kind, left)
    if (!left) {
      busy.delete(kind)
      for (const notify of listeners) notify()
    }
  }
}
