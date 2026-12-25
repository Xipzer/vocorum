// Every live list (Mentions, the side panels, the channel list) keeps what the
// reader looks at where it is when rows change by themselves. Chromium anchors scrolling by
// itself; WebKit (the Mac and iPhone apps) does not, so this does it the same way on both:
// - The anchors are the first rows at least partly in view, and where their tops sat. When
//   anything in the list changes (a row arrives, leaves or grows above them), the scroll moves by
//   their shift, so they stay put on screen. With three of them, one that moved on its own (a
//   thread that rose in its list) is outvoted by the two that moved with the page.
// - A row leaving near the end cannot pull the view up under the reader: room is kept at the list's
//   foot, but only as much as holds what is in view where it is, and only until the reader scrolls
//   the list himself. Then it goes at once, so the list never ends past its last row again (it moves
//   the rows the way he is scrolling them anyway).
// Mutation and resize callbacks both run before the next paint, so a correction never shows.

import { useLayoutEffect, useRef, type RefObject } from 'react'
import { MOMENT } from './follow.ts'
import { listen } from './perf.ts'
import { restTop } from './rows-glide.ts'

// A scrollTop correction cancels a native smooth scroll, even if it only
// adjusts for one inserted row. While travelling, remember instead of moving.
const travelling = new WeakMap<Element, { done: () => void; over: Promise<void> }>()
// A list's own run (its top, a jump, the New line) is on its way: no other writer moves it meanwhile.
export const travellingList = (el: Element) => travelling.has(el)
/** That run's end, for what must wait for it. */
export const travelOver = (el: Element) => travelling.get(el)?.over
export function scrollList(el: Element, run: () => void, target?: Element) {
  travelling.get(el)?.done()
  const listeners = new AbortController()
  let ended = () => {}
  const over = new Promise<void>((resolve) => { ended = resolve })
  let timer: number, frame = 0
  const done = () => {
    clearTimeout(timer)
    cancelAnimationFrame(frame)
    listeners.abort()
    travelling.delete(el)
    ended()
  }
  const settle = () => {
    done()
    // A growing list can move the destination past the old scroll limit.
    // Only finish a still-hidden target, never a jump the reader interrupted.
    if (!target || !el.isConnected || !el.contains(target) || el.closest('[data-covered], [data-leaving]')) return
    const view = el.getBoundingClientRect(), row = target.getBoundingClientRect()
    if (row.top < view.top || row.bottom > view.bottom) target.scrollIntoView({ block: 'center', behavior: 'instant' })
  }
  const moving = () => {
    clearTimeout(timer)
    cancelAnimationFrame(frame)
    // Also ends a no-op and engines without scrollend. On a busy page this is due before the scroll
    // events it held up; they come with the next frame, ahead of its callbacks.
    timer = window.setTimeout(() => { frame = requestAnimationFrame(settle) }, 160)
  }
  travelling.set(el, { done, over })
  const interrupt = { signal: listeners.signal, capture: true, passive: true }
  document.addEventListener('pointerdown', done, interrupt)
  listen(document, 'wheel', done, interrupt)
  document.addEventListener('keydown', done, interrupt)
  el.addEventListener('scrollend', settle, { signal: listeners.signal })
  listen(el, 'scroll', moving, { signal: listeners.signal, passive: true })
  moving()
  run()
}

export function anchorScroll(el: HTMLElement): () => void {
  el.style.overflowAnchor = 'none'
  const pad = parseFloat(getComputedStyle(el).paddingBottom) || 0
  let anchors: Array<{ row: Element; top: number }> = []
  let room = 0
  // Where the list stood when the room was last given: a scroll from anywhere else is the reader's.
  let heldAt = 0
  let rememberedAt = el.scrollTop
  // A wheel or a trackpad moving the list, and the glide it goes on in. On an iPad a position written
  // by script ends that glide at once, so while it moves the list is the system's, as in a chat (follow.ts).
  let wheeled = 0
  let moving = 0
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
    rememberedAt = el.scrollTop
    const view = el.getBoundingClientRect().top
    anchors = []
    let spanning: { row: Element; top: number } | null = null
    const walk = (parent: Element) => {
      for (const row of parent.children) {
        if (anchors.length === 3) return
        const box = row.getBoundingClientRect()
        // A box that is only its rows (a group of threads) has no place of its own: they stand in the list themselves.
        if (!box.height && getComputedStyle(row).display === 'contents') walk(row)
        const top = restTop(row)
        if (!box.height || top + box.height <= view + 1) continue
        const position = getComputedStyle(row).position
        if (position === 'sticky' || position === 'fixed') continue
        if (top >= view - 1) anchors.push({ row, top: top - view })
        else {
          spanning = { row, top: top - view }
          walk(row)
        }
      }
    }
    walk(el)
    if (!anchors.length && spanning) anchors = [spanning]
    if (room && Math.abs(el.scrollTop - heldAt) >= 1) keep(0)
  }
  // The room that keeps a view scrolled to `top` where it is: what of it would lie past the list's end.
  const needed = (top: number) => (top > 0 ? Math.max(0, Math.ceil(top + el.clientHeight - (el.scrollHeight - room))) : 0)
  const sizes = new ResizeObserver(() => changed())
  const watchChildren = () => {
    sizes.disconnect()
    for (const child of el.children) sizes.observe(child)
  }
  const changed = () => {
    if (travelling.has(el) || performance.now() < moving) return remember()
    // A mutation may run before the scroll event for a wheel, flick or jump.
    // Only a shorter list clamping the old position is ours to undo.
    if (el.scrollTop !== rememberedAt && rememberedAt <= el.scrollHeight - el.clientHeight) {
      remember()
      return
    }
    // A list that got shorter may already have pulled the view up to its new end: the anchors'
    // shift includes that, and the room is what lets the view go back.
    if (el.scrollTop > 0) {
      const view = el.getBoundingClientRect().top
      const shifts = anchors.filter((a) => a.row.isConnected).map((a) => restTop(a.row) - view - a.top).sort((a, b) => a - b)
      const shift = shifts.length ? shifts[Math.floor((shifts.length - 1) / 2)]! : 0
      const top = el.scrollTop + (Math.abs(shift) >= 1 ? shift : 0)
      keep(needed(top))
      if (top !== el.scrollTop) el.scrollTop = top
      heldAt = el.scrollTop
    } else keep(0)
    remember()
  }
  const shape = new MutationObserver((records) => {
    if (records.some((r) => r.target === el)) watchChildren()
    changed()
  })
  shape.observe(el, { childList: true, subtree: true, characterData: true })
  watchChildren()
  remember()
  const offWheel = listen(el, 'wheel', (e) => { if (!e.ctrlKey) wheeled = performance.now() + MOMENT }, { passive: true })
  const offRemember = listen(el, 'scroll', () => {
    const now = performance.now()
    if (now < Math.max(wheeled, moving)) moving = now + MOMENT
    remember()
  }, { passive: true })
  return () => {
    travelling.get(el)?.done()
    offWheel()
    offRemember()
    sizes.disconnect()
    shape.disconnect()
    el.style.overflowAnchor = ''
    el.style.paddingBottom = ''
  }
}

// Held from when the list's element appears (it may be drawn after a first loading state) until
// it goes or is replaced; not redone on every draw.
export function useScrollAnchor(scroller: RefObject<HTMLElement | null>, query = '') {
  const held = useRef<{ el: HTMLElement; query: string; stop: () => void } | null>(null)
  // Drop anchors from a previous query before mutation observers can restore them.
  useLayoutEffect(() => {
    const el = scroller.current
    if (held.current?.el === el && held.current.query === query) return
    held.current?.stop()
    held.current = el ? { el, query, stop: anchorScroll(el) } : null
  })
  useLayoutEffect(() => () => { held.current?.stop(); held.current = null }, [])
}
