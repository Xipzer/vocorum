// Every live list (the Dashboard, Mentions, the side panels, the channel list) keeps what the
// reader looks at where it is when rows change by themselves. Chromium anchors scrolling by
// itself; WebKit (the Mac and iPhone apps) does not, so this does it the same way on both:
// - The anchors are the first rows at least partly in view, and where their tops sat. When
//   anything in the list changes (a row arrives, leaves or grows above them), the scroll moves by
//   their shift, so they stay put on screen. With three of them, one that moved on its own (a
//   thread that rose in its list) is outvoted by the two that moved with the page.
// - The list never gets shorter while the reader is scrolled down: room is kept at its foot up to
//   the tallest it was, so a row leaving near the end cannot pull the view up under them. The room
//   is given back once they are at the top again, where nothing can move.
// Mutation and resize callbacks both run before the next paint, so a correction never shows.

import { useEffect, useRef, type RefObject } from 'react'
import { listen } from './perf.ts'

export function anchorScroll(el: HTMLElement): () => void {
  el.style.overflowAnchor = 'none'
  const pad = parseFloat(getComputedStyle(el).paddingBottom) || 0
  let anchors: Array<{ row: Element; top: number }> = []
  let tallest = 0
  let room = 0
  const keep = (next: number) => {
    if (next === room) return
    room = next
    el.style.paddingBottom = room ? `${pad + room}px` : ''
  }
  // The anchors: walking down from the list, a box wholly above the view is passed over, one that
  // starts in view is an anchor, and one that straddles the top edge is opened (what changes inside
  // a section that began above the view does not move the section's own top). A pinned box (sticky
  // pills, a sticky header) never moves with the list and is never one. Cheap: only the boxes along
  // the top edge are read.
  const remember = () => {
    const view = el.getBoundingClientRect().top
    anchors = []
    let spanning: { row: Element; top: number } | null = null
    const walk = (parent: Element) => {
      for (const row of parent.children) {
        if (anchors.length === 3) return
        const box = row.getBoundingClientRect()
        if (!box.height || box.bottom <= view + 1) continue
        const position = getComputedStyle(row).position
        if (position === 'sticky' || position === 'fixed') continue
        if (box.top >= view - 1) anchors.push({ row, top: box.top - view })
        else {
          spanning = { row, top: box.top - view }
          walk(row)
        }
      }
    }
    walk(el)
    if (!anchors.length && spanning) anchors = [spanning]
    if (el.scrollTop <= 0 && room) {
      tallest = 0
      keep(0)
    }
  }
  const sizes = new ResizeObserver(() => changed())
  const watchChildren = () => {
    sizes.disconnect()
    for (const child of el.children) sizes.observe(child)
  }
  const changed = () => {
    const natural = el.scrollHeight - room
    if (el.scrollTop > 0) {
      tallest = Math.max(tallest, natural)
      keep(Math.max(0, tallest - natural))
      const view = el.getBoundingClientRect().top
      const shifts = anchors.filter((a) => a.row.isConnected).map((a) => a.row.getBoundingClientRect().top - view - a.top).sort((a, b) => a - b)
      const shift = shifts.length ? shifts[Math.floor((shifts.length - 1) / 2)]! : 0
      if (Math.abs(shift) >= 1) el.scrollTop += shift
    } else tallest = natural
    remember()
  }
  const shape = new MutationObserver((records) => {
    if (records.some((r) => r.target === el)) watchChildren()
    changed()
  })
  shape.observe(el, { childList: true, subtree: true, characterData: true })
  watchChildren()
  remember()
  const offRemember = listen(el, 'scroll', remember, { passive: true })
  return () => {
    offRemember()
    sizes.disconnect()
    shape.disconnect()
    el.style.overflowAnchor = ''
    el.style.paddingBottom = ''
  }
}

// Held from when the list's element appears (it may be drawn after a first loading state) until
// it goes or is replaced; not redone on every draw.
export function useScrollAnchor(scroller: RefObject<HTMLElement | null>) {
  const held = useRef<{ el: HTMLElement; stop: () => void } | null>(null)
  useEffect(() => {
    const el = scroller.current
    if (held.current?.el === el) return
    held.current?.stop()
    held.current = el ? { el, stop: anchorScroll(el) } : null
  })
  useEffect(() => () => held.current?.stop(), [])
}
