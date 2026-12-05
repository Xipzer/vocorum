// Phones, a prototype behind a switch on the device (localStorage `vocorum.nav-scroll` = '1',
// off unless set): the list and the chat lie side by side in one sideways scroller that snaps to
// either (`.app`, 11-phone-stack.css), so a swipe between them is the system's own scroll,
// drawn by the compositor at the screen's rate, where today's swipe moves them from script on
// each touch move. The list's drift and dimming beneath the chat ride the scroll position
// (a scroll-driven animation); where the browser has none they are simply right at rest.
// A tap, Back and a link still say which shows (App.tsx `drawer`); the scroller is brought
// there, and a swipe that comes to rest on the other one says so in turn.

import { isPhone } from './viewport.ts'
import { motion } from './text.ts'

export const NAV_SCROLL = 'vocorum.nav-scroll'

const wanted = (() => {
  try {
    return localStorage.getItem(NAV_SCROLL) === '1'
  } catch {
    return false
  }
})()

/** The scroller is in use: the switch is on, on a phone, with motion allowed. */
export const navScrolls = () => wanted && isPhone() && motion() !== 'auto'

/** Keeps `html[data-nav-scroll]` in step with navScrolls(), for stylesheets. */
export function markNavScroll() {
  if (!wanted) return
  const mark = () => document.documentElement.toggleAttribute('data-nav-scroll', navScrolls())
  mark()
  for (const q of ['(max-width: 767px)', '(prefers-reduced-motion: reduce)']) window.matchMedia(q).addEventListener('change', mark)
}

const scroller = () => document.querySelector<HTMLElement>('.app')

/** Brings the scroller to the list (true) or the chat; `glide` on the system's own scroll. */
export function navScrollTo(listed: boolean, glide: boolean) {
  const app = scroller()
  if (!app || !navScrolls()) return
  const left = listed ? 0 : app.scrollWidth - app.clientWidth
  if (Math.abs(app.scrollLeft - left) < 1) return
  app.scrollTo({ left, behavior: glide ? 'smooth' : 'instant' })
}

/** Where the scroller came to rest after a swipe or a glide: `true` on the list. */
export function onNavRest(rest: (listed: boolean) => void) {
  const app = scroller()
  if (!app) return () => {}
  let timer = 0
  let fingers = 0
  const settled = () => {
    window.clearTimeout(timer)
    if (fingers) return
    const max = app.scrollWidth - app.clientWidth
    const at = app.scrollLeft
    if (max <= 0) return
    if (at <= 2 || at >= max - 2) return rest(at <= 2)
    // Between the two: its snap is still to come, or this browser has none. Taken to the nearer.
    timer = window.setTimeout(() => {
      const now = app.scrollLeft
      if (now > 2 && now < max - 2 && !fingers) app.scrollTo({ left: now < max / 2 ? 0 : max, behavior: 'smooth' })
    }, 200)
  }
  // Without scrollend: the last scroll event, with no finger down, is the rest.
  const scrolled = () => {
    window.clearTimeout(timer)
    timer = window.setTimeout(settled, 120)
  }
  const touches = (e: TouchEvent) => {
    fingers = e.touches.length
    if (!fingers) scrolled()
  }
  const ends = 'onscrollend' in window
  app.addEventListener(ends ? 'scrollend' : 'scroll', ends ? settled : scrolled, { passive: true })
  if (!ends) for (const t of ['touchstart', 'touchend', 'touchcancel'] as const) app.addEventListener(t, touches, { passive: true })
  return () => {
    window.clearTimeout(timer)
    app.removeEventListener(ends ? 'scrollend' : 'scroll', ends ? settled : scrolled)
    if (!ends) for (const t of ['touchstart', 'touchend', 'touchcancel'] as const) app.removeEventListener(t, touches)
  }
}
