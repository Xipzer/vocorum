// An open page keeps running the build it loaded, so after the hub is updated a browser tab or
// the Home Screen app would show the old interface until someone reloaded it. Each time the
// connection to the hub comes back, and when the hub says it serves another build, the page asks which build the hub serves now, and moves to it
// when that costs the person nothing: at once if they are not looking (the page is hidden) or have
// only just come back to it, otherwise the next time the page is hidden or has sat untouched for
// five minutes. Never during a call, a recording, an upload or an open shell. Typed drafts survive a reload.
//
// The desktop app moves the same way to a signed interface update its shell has checked and
// stored (UI over the air): it asks the shell whether one is ready, tells it to switch, reloads,
// and once the page has drawn, says so, which keeps that interface; otherwise the shell goes back.
//
// An app that says when it comes to the front (`vocorum:resumed`, feature `resumed`) moves only
// then: a new interface is there when he next opens the app, never under him while it is open,
// hidden or put down. Not while he is typing in a box (it holds text and has focus), nor during a
// call, a recording, an upload or an open shell: then the next time it comes to the front. A return after less
// than a second away is not one: a menu, a dialog or a picker of the system took focus for a
// moment (the desktop app counts focus). A switch to another app and back, two seconds, is one.

import { busy } from './busy.ts'
import { appCan, invoke, native } from './native.ts'

const ENTRY = /<script[^>]+type="module"[^>]+src="(\/assets\/[^"]+)"/
const UNTOUCHED = 5 * 60_000
// Arriving back: the page became visible this recently, and nothing has been touched since.
const ARRIVING = 3_000
const TRIED = 'fresh:tried'
// The shortest time away that makes a return to the app (see above).
const AWAY = 1_000

/** The entry script a page's HTML names, or null (the dev server's HTML names none under /assets/). */
export const entryOf = (html: string) => ENTRY.exec(html)?.[1] ?? null

/** Whether a page that knows of a newer build may move to it now. */
export function mayReload(now: { hidden: boolean; busy: boolean; sinceTouch: number; sinceShown: number }): boolean {
  if (now.busy) return false
  if (now.hidden) return true
  return now.sinceTouch >= UNTOUCHED || (now.sinceShown <= ARRIVING && now.sinceTouch > now.sinceShown)
}

/** Whether an app that has just come to the front may move to a newer build now. */
export function mayReloadOnResume(now: { busy: boolean; typing: boolean; hiddenMs?: number }): boolean {
  return !now.busy && !now.typing && (now.hiddenMs === undefined || now.hiddenMs >= AWAY)
}

// A box with focus that holds text: what he is writing.
function typing() {
  const el = document.activeElement
  if (el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement) return el.value.trim() !== ''
  return el instanceof HTMLElement && el.isContentEditable && (el.textContent ?? '').trim() !== ''
}

/** `onMaybeNew` calls back each time the connection to the hub has come back, or the hub says it serves another build. */
export function keepFresh(onMaybeNew: (check: () => void) => void) {
  const loaded = document.querySelector<HTMLScriptElement>('script[type="module"][src^="/assets/"]')?.getAttribute('src') ?? null
  // The dev server has no build.
  if (!loaded) return
  if (native) drawn()
  let waiting: string | null = null
  let touched = performance.now()
  let shown = performance.now()
  const touch = () => (touched = performance.now())
  // `resumed`: back at the front of the app, after this long away (if the app says).
  const move = (resumed?: { hiddenMs?: number }) => {
    if (!waiting) return
    if (appCan('resumed') ? !resumed || !mayReloadOnResume({ busy: busy.size > 0, typing: typing(), hiddenMs: resumed.hiddenMs }) : !mayReload({ hidden: document.visibilityState === 'hidden', busy: busy.size > 0, sinceTouch: performance.now() - touched, sinceShown: performance.now() - shown })) return
    // Once per build: a page that still loads the old one after reloading (a cache in between) must not loop.
    if (sessionStorage.getItem(TRIED) === waiting) return
    const target = waiting
    sessionStorage.setItem(TRIED, target)
    if (native) void invoke('ui_apply').then(() => location.reload(), () => {
      // No reload took place. If the shell still offers this build on the next
      // safe return, let it try again. Don't clear a newer build's guard.
      if (sessionStorage.getItem(TRIED) === target) sessionStorage.removeItem(TRIED)
      if (waiting === target) waiting = null
    })
    else location.reload()
  }
  const check = async (resumed?: { hiddenMs?: number }) => {
    if (native) {
      const ready = await invoke<number | null>('ui_pending').catch(() => null)
      waiting = ready ? `ui:${ready}` : null
      return move(resumed)
    }
    try {
      const response = await fetch('/', { cache: 'no-store', credentials: 'same-origin' })
      const served = response.ok ? entryOf(await response.text()) : null
      waiting = served && served !== loaded ? served : null
    } catch {
      // Offline or the hub is restarting: the next reconnect asks again.
    }
    move(resumed)
  }
  for (const type of ['pointerdown', 'keydown', 'wheel', 'touchstart']) window.addEventListener(type, touch, { capture: true, passive: true })
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') shown = performance.now()
    move()
  })
  window.addEventListener('vocorum:resumed', (e) => {
    shown = performance.now()
    const away = (e as CustomEvent<{ hiddenMs?: unknown } | null>).detail?.hiddenMs
    void check({ hiddenMs: typeof away === 'number' ? away : undefined })
  })
  window.setInterval(native ? () => void check() : () => move(), 60_000)
  onMaybeNew(() => void check())
}

/** Runs `fn` once: at the next frame, or after a second when no frame comes (a window that is not shown gets none). */
export function atNextFrame(fn: () => void, frame: (cb: () => void) => unknown = (cb) => requestAnimationFrame(cb), timer: (cb: () => void, ms: number) => unknown = (cb, ms) => window.setTimeout(cb, ms)) {
  let done = false
  const once = () => {
    if (done) return
    done = true
    fn()
  }
  frame(once)
  timer(once, 1000)
}

// The app's own tree has committed (main.tsx says so from inside it). What is in #root says nothing:
// index.html carries a splash there before any script runs, and a tree that threw leaves it empty.
let mounted = () => {}
const whenMounted = new Promise<void>((resolve) => (mounted = resolve))
export const uiMounted = () => mounted()

/** Runs `tell` once the app's own tree has committed, then drawn (or a second passed with no frame). */
export function onceMounted(tell: () => void, next: (fn: () => void) => void = atNextFrame) {
  void whenMounted.then(() => next(tell))
}

// Tells the desktop shell this page's own code ran and mounted. On screen that is after a frame; in a
// window that is not shown the second stands in: the shell takes silence for a page that never
// started and goes back to the interface before.
function drawn() {
  onceMounted(() => void invoke('ui_loaded').catch(() => {}))
}
