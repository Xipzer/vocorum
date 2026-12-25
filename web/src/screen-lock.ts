// A computer whose screen is locked can leave the window its focus, so a chat open in it would still count as being read.
// The app hears the lock (screen.rs, feature "screen-lock"). A browser cannot say it, and a phone hides the page by itself.

import { view } from './guests/view.ts'
import { appCan, appReady, invoke } from './native.ts'

let locked = false
let asks = 0
const listeners = new Set<() => void>()
export const screenLocked = () => locked
export function onScreenLock(f: () => void): () => void {
  listeners.add(f)
  return () => void listeners.delete(f)
}

// Everything here that asks whether he reads this page (read marks, what the hub is told, films) asks the document for
// the focus, so the document tells the truth, as it does behind another hub's page (hubs/hubs.ts).
function tellTruth() {
  const focused = document.hasFocus.bind(document)
  Object.defineProperty(document, 'hasFocus', { configurable: true, value: () => !locked && focused() })
}

function say(now: boolean) {
  if (now === locked) return
  // A window in front loses the focus to the lock and gets it back, with the events of any other window he leaves.
  const left = document.hasFocus()
  locked = now
  if (left) window.dispatchEvent(new Event('blur'))
  else if (document.hasFocus()) window.dispatchEvent(new Event('focus'))
  for (const f of listeners) f()
}

const read = async () => {
  // Two answers can come in the other order: only the last one asked for is the state now.
  const mine = ++asks, now = await invoke<boolean>('screen_locked').catch(() => false)
  if (mine === asks) say(now)
}

// Behind a lock no key and no press reaches this page. One that does says that the word of its opening was lost: without
// this he would read on, with nothing marked as read and an alert for each message.
const here = (e: Event) => { if (locked && e.isTrusted) { asks++; say(false) } }

if (!view) void appReady.then(() => {
  if (!appCan('screen-lock')) return
  tellTruth()
  window.addEventListener('vocorum-screen', () => void read())
  for (const type of ['keydown', 'pointerdown']) window.addEventListener(type, here, { capture: true, passive: true })
  void read()
})
