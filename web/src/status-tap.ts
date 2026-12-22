// iPhone and iPad app: a tap on the status bar arrives as the window event "vocorum:status-tap"
// (StatusTap.swift). As iOS does, the list in front scrolls to its top: the one under the middle
// of the screen, so a panel or the channel list over the chat wins. The chat goes to the top of
// what is loaded; whatever loads above it then is the chat's own paging, not a run to the start.

import { motion } from './text.ts'
import { scrollList } from './scroll-anchor.ts'

const scrolls = (el: Element) => {
  if (el.scrollHeight <= el.clientHeight + 1) return false
  const y = getComputedStyle(el).overflowY
  return y === 'auto' || y === 'scroll'
}

/** The window event that says which list is about to run to its top (`detail`). */
export const TO_TOP = 'vocorum:to-top'

function frontScroller(): Element | null {
  const w = window.innerWidth
  const h = window.innerHeight
  for (const fy of [0.5, 0.4, 0.6, 0.3, 0.7]) {
    for (const fx of [0.5, 0.75]) {
      for (let el = document.elementFromPoint(w * fx, h * fy); el && el !== document.documentElement; el = el.parentElement) if (scrolls(el)) return el
    }
  }
  return null
}

export function installStatusTap() {
  const tap = () => {
    const el = frontScroller()
    // Its owner hears of it first: what the list is to have at its top is drawn before the run begins.
    if (el) window.dispatchEvent(new CustomEvent(TO_TOP, { detail: el }))
    if (el) scrollList(el, () => el.scrollTo({ top: 0, behavior: motion() }))
  }
  window.addEventListener('vocorum:status-tap', tap)
  return () => window.removeEventListener('vocorum:status-tap', tap)
}
