// An open page keeps running the build it loaded, so after the hub is updated a browser tab or
// the Home Screen app would show the old interface until someone reloaded it. Each time the
// connection to the hub comes back, the page asks which build the hub serves now, and moves to it
// when that costs the person nothing: at once if they are not looking (the page is hidden) or have
// only just come back to it, otherwise the next time the page is hidden or has sat untouched for
// five minutes. Never during a call, a recording or an upload. Typed drafts survive a reload.

import { busy } from './busy.ts'
import { native } from './native.ts'

const ENTRY = /<script[^>]+type="module"[^>]+src="(\/assets\/[^"]+)"/
const UNTOUCHED = 5 * 60_000
// Arriving back: the page became visible this recently, and nothing has been touched since.
const ARRIVING = 3_000
const TRIED = 'fresh:tried'

/** The entry script a page's HTML names, or null (the dev server's HTML names none under /assets/). */
export const entryOf = (html: string) => ENTRY.exec(html)?.[1] ?? null

/** Whether a page that knows of a newer build may move to it now. */
export function mayReload(now: { hidden: boolean; busy: boolean; sinceTouch: number; sinceShown: number }): boolean {
  if (now.busy) return false
  if (now.hidden) return true
  return now.sinceTouch >= UNTOUCHED || (now.sinceShown <= ARRIVING && now.sinceTouch > now.sinceShown)
}

/** `onReconnect` calls back each time the connection to the hub has come back. */
export function keepFresh(onReconnect: (check: () => void) => void) {
  const loaded = document.querySelector<HTMLScriptElement>('script[type="module"][src^="/assets/"]')?.getAttribute('src') ?? null
  // The desktop app carries its own interface and has its own updater; the dev server has no build.
  if (native || !loaded) return
  let waiting: string | null = null
  let touched = performance.now()
  let shown = performance.now()
  const touch = () => (touched = performance.now())
  const move = () => {
    if (!waiting || !mayReload({ hidden: document.visibilityState === 'hidden', busy: busy.size > 0, sinceTouch: performance.now() - touched, sinceShown: performance.now() - shown })) return
    // Once per build: a page that still loads the old one after reloading (a cache in between) must not loop.
    if (sessionStorage.getItem(TRIED) === waiting) return
    sessionStorage.setItem(TRIED, waiting)
    location.reload()
  }
  const check = async () => {
    try {
      const response = await fetch('/', { cache: 'no-store', credentials: 'same-origin' })
      const served = response.ok ? entryOf(await response.text()) : null
      waiting = served && served !== loaded ? served : null
    } catch {
      // Offline or the hub is restarting: the next reconnect asks again.
    }
    move()
  }
  for (const type of ['pointerdown', 'keydown', 'wheel', 'touchstart']) window.addEventListener(type, touch, { capture: true, passive: true })
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') shown = performance.now()
    move()
  })
  window.setInterval(move, 60_000)
  onReconnect(() => void check())
}
