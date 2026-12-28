// Every live list (Mentions, the side panels, the channel list) keeps what the
// reader looks at where it is when rows change by themselves. Chromium anchors scrolling by
// itself; WebKit (the Mac and iPhone apps) does not, so this does it the same way on both:
// - What scrolls the list is held: the list itself, or the box around it (a phone's drawer scrolls its panel whole).
// - The anchors are the first rows at least partly in view, and where their tops sat. When
//   anything in the list changes (a row arrives, leaves or grows above them), the scroll moves by
//   their shift, so they stay put on screen. With three of them, one that moved on its own (a
//   thread that rose in its list) is outvoted by the two that moved with the page. While he presses
//   on something, that alone is the anchor.
// - A row leaving near the end cannot pull the view up under the reader: room is kept at the list's
//   foot, but only as much as holds what is in view where it is, and only until the reader scrolls
//   the list himself. Then it goes at once, so the list never ends past its last row again (it moves
//   the rows the way he is scrolling them anyway).
// - While his hand moves the list, and as it goes on from there, its place is the system's.
// Mutation and resize callbacks both run before the next paint, so a correction never shows.

import { useLayoutEffect, useRef, type RefObject } from 'react'
import { MOMENT } from './follow.ts'
import { followTouch, SLOP } from './gesture.ts'
import { listen } from './perf.ts'
import { restTop } from './rows-glide.ts'
import { changedIn, GIVE, placed, scrollerOf, scrolls, stoodAt } from './scroller.ts'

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
  // The end of what moved it before can be told only now, as this run sets out: it is over if it then stands still.
  const stopped = () => {
    const was = el.scrollTop
    clearTimeout(timer)
    cancelAnimationFrame(frame)
    frame = requestAnimationFrame(() => { frame = requestAnimationFrame(() => (el.scrollTop === was ? settle() : moving())) })
  }
  travelling.set(el, { done, over })
  const interrupt = { signal: listeners.signal, capture: true, passive: true }
  document.addEventListener('pointerdown', done, interrupt)
  listen(document, 'wheel', done, interrupt)
  document.addEventListener('keydown', done, interrupt)
  el.addEventListener('scrollend', stopped, { signal: listeners.signal })
  listen(el, 'scroll', moving, { signal: listeners.signal, passive: true })
  moving()
  run()
}

type Mark = { row: Element; top: number }
type Holder = { lists: number; stop: () => void; atRest: (run: () => void) => void }
// One for each box that scrolls: two with a memory of their own on the same one undid each other's work.
const holders = new WeakMap<Element, Holder>()
/** The click a lift makes comes a moment after it, and must still find what was pressed. */
export const CLICK_MS = 120

/** How tall the rows are that came with these changes. */
const cameIn = (records: MutationRecord[]) => new Set(records.flatMap((r) => [...r.addedNodes]).filter((n): n is HTMLElement => n instanceof HTMLElement && n.isConnected))
const heights = (rows: Set<HTMLElement>) => [...rows].filter((row) => ![...rows].some((other) => other !== row && other.contains(row))).reduce((all, row) => all + row.offsetHeight, 0)

function hold(el: HTMLElement): Holder {
  el.style.overflowAnchor = 'none'
  // Its own room, over its rows and under them.
  const pads = () => { const { paddingTop, paddingBottom } = getComputedStyle(el); return [paddingTop, paddingBottom].map((v) => parseFloat(v) || 0) as [number, number] }
  let anchors: Mark[] = [], pressed: Mark | undefined
  let [head, own] = pads(), room = 0
  // Where the list stood when the room was last given: a scroll from anywhere else is the reader's.
  let heldAt = 0
  // As last seen: where it stands, how tall its view is, and how much more there is below that.
  let at = 0, high = 0, below = 0
  const keep = (next: number) => {
    if (next === room) return
    room = next
    el.style.paddingBottom = room ? `${own + room}px` : ''
  }
  // The anchors: walking down from the list, a box wholly above the view is passed over, one that
  // starts in view is an anchor, and one that straddles the top edge is opened (what changes inside
  // a section that began above the view does not move the section's own top). A pinned box (sticky
  // pills, a sticky header) never moves with the list and is never one, and what it lies over is
  // not in view. Cheap: only the boxes along the top edge are read.
  const remember = () => {
    at = el.scrollTop
    high = el.clientHeight
    below = el.scrollHeight - room - high - at
    const view = el.getBoundingClientRect().top
    let edge = view, spanning: Mark | undefined
    anchors = []
    const walk = (parent: Element) => {
      for (const row of parent.children) {
        if (anchors.length === 3) return
        const box = row.getBoundingClientRect()
        // A box that is only its rows (a group of threads) has no place of its own: they stand in the list themselves.
        if (!box.height && getComputedStyle(row).display === 'contents') walk(row)
        const top = restTop(row)
        if (!box.height || top + box.height <= edge + 1) continue
        const position = getComputedStyle(row).position
        if (position === 'sticky' || position === 'fixed') {
          if (position === 'sticky' && box.top <= edge + 1 && box.bottom < view + high / 2) edge = box.bottom
          continue
        }
        if (top >= edge - 1) anchors.push({ row, top: top - view })
        else {
          spanning = { row, top: top - view }
          walk(row)
        }
      }
    }
    walk(el)
    if (!anchors.length && spanning) anchors = [spanning]
    if (pressed) pressed.top = restTop(pressed.row) - view
    if (room && Math.abs(at - heldAt) >= 1) keep(0)
  }

  // His finger, a wheel or a trackpad moves the list, and it goes on from there by itself. That is over after a moment's
  // silence only if the list has then not moved over two frames either: a page that stands still hears of no scroll (follow.ts).
  let wheeled = 0, touching = false, moving = false, quiet = 0
  const waiting = new Set<() => void>()
  const goes = () => {
    moving = true
    window.clearTimeout(quiet)
    const mine = quiet = window.setTimeout(() => {
      const was = el.scrollTop
      requestAnimationFrame(() => requestAnimationFrame(() => {
        if (quiet !== mine) return
        if (touching || el.scrollTop !== was) return goes()
        moving = false
        stands()
      }))
    }, MOMENT)
  }
  // Until then a place written by script would end an iPhone's glide there and then. What came or went above is taken up by
  // the list's first box, and becomes the list's place once it stands.
  let first: HTMLElement | undefined, margin = 0, lifted = 0
  const lift = (by: number) => {
    if (Math.abs(by) < 1) return
    if (!first?.isConnected) {
      first = [...el.children].find((box): box is HTMLElement => box instanceof HTMLElement && box.getClientRects().length > 0 && !/absolute|fixed/.test(getComputedStyle(box).position))
      if (!first) return
      margin = parseFloat(getComputedStyle(first).marginTop) || 0
      lifted = 0
    }
    lifted += by
    first.style.marginTop = `${margin - lifted}px`
  }
  const stands = () => {
    if (first) {
      first.style.marginTop = ''
      first = undefined
      changed([], true)
      placed(el)
    }
    for (const run of [...waiting]) { waiting.delete(run); run() }
  }

  const sizes = new ResizeObserver(() => {
    if (!room) [head, own] = pads()
    changed()
  })
  const watchChildren = () => {
    sizes.disconnect()
    // By its outer edge: the room at its foot is no other size.
    sizes.observe(el, { box: 'border-box' })
    for (const child of el.children) sizes.observe(child)
  }
  // `all`: also of a list that stands at its very top, where what comes in first pushes the rest down.
  const changed = (records: MutationRecord[] = [], all = false) => {
    if (travelling.has(el)) {
      remember()
      stoodAt.set(el, at)
      return changedIn(el)
    }
    // Where a row's look hangs on its list's width (@container) WebKit lays the list out once with the rows that went gone and
    // those that came not there yet, and fits its place to that: a row that went as another came in had the list slip by it, and
    // that looked like his own scroll. With ample room at the foot nothing is fitted, and what moved since is somebody's scroll.
    // (Never more than its view: a box is at least as tall as its padding.)
    const ample = !moving && at > GIVE && below < high ? Math.max(0, high - head - own - room) : 0
    if (ample) el.style.paddingBottom = `${own + room + ample}px`
    const now = el.scrollTop, tall = el.clientHeight
    // How long the list is without that room. (A row on its way up, drawn past the end, is drawn within it.)
    const long = el.scrollHeight - ample - room
    const view = el.getBoundingClientRect().top
    // Laid out before this was heard, it has been fitted already: to what it is without the rows that came. (Or it has got shorter than that.)
    const fitted = now < at && (at > long - tall || (now > 0 && Math.abs(long - heights(cameIn(records)) - tall - now) < 24))
    stoodAt.set(el, fitted && !moving ? at : now)
    let to = now
    if (moving || now === at || fitted) {
      const marks = pressed?.row.isConnected ? [pressed] : at > GIVE || all ? anchors.filter((a) => a.row.isConnected) : []
      const shift = () => marks.map((a) => restTop(a.row) - view - a.top).sort((a, b) => a - b)[(marks.length - 1) >> 1]!
      if (moving) {
        // Once more where a margin of its own took some of it.
        if (marks.length) for (let i = 0; i < 2; i++) lift(shift() + now - at)
      } else if (marks.length && Math.abs(shift()) >= 1) to = Math.max(0, now + shift())
    }
    if (!moving) {
      // The room that keeps a view scrolled to there where it is: what of it would lie past the list's end.
      room = to > 0 && to < long && (now === at || fitted) ? Math.max(0, Math.min(Math.ceil(to + tall - long), Math.floor(tall - head - own))) : 0
      const foot = room ? `${own + room}px` : ''
      if (el.style.paddingBottom !== foot) el.style.paddingBottom = foot
      if (to !== now) el.scrollTop = to
      heldAt = el.scrollTop
    }
    remember()
    changedIn(el)
  }
  const shape = new MutationObserver((records) => {
    if (records.some((r) => r.target === el)) watchChildren()
    changed(records)
  })
  shape.observe(el, { childList: true, subtree: true, characterData: true })
  watchChildren()
  remember()
  changedIn(el)

  // What he presses stays under his finger, also where the list has nothing to scroll yet: until he draws it off, or the click
  // has found it. What the click itself changes takes its place as ever.
  let letGo = () => {}
  const press = (e: PointerEvent) => {
    letGo()
    if (!(e.target instanceof Element) || e.target === el) return
    pressed = { row: e.target, top: restTop(e.target) - el.getBoundingClientRect().top }
    const heard = new AbortController(), on = { capture: true, signal: heard.signal }
    let timer = 0
    letGo = () => {
      heard.abort()
      window.clearTimeout(timer)
      pressed = undefined
    }
    listen(window, 'pointermove', (m) => { if (Math.hypot(m.clientX - e.clientX, m.clientY - e.clientY) > SLOP) letGo() }, on)
    window.addEventListener('pointerup', () => { timer = window.setTimeout(letGo, CLICK_MS) }, on)
    for (const kind of ['pointercancel', 'dragstart', 'click']) window.addEventListener(kind, letGo, on)
    window.addEventListener('blur', letGo, { signal: heard.signal })
  }
  el.addEventListener('pointerdown', press, { capture: true, passive: true })
  const offs = [
    () => el.removeEventListener('pointerdown', press, true),
    listen(el, 'wheel', (e) => { if (!e.ctrlKey) wheeled = performance.now() + MOMENT }, { passive: true }),
    listen(el, 'scroll', () => {
      // Its own writing is heard too.
      if (el.scrollTop !== heldAt && (touching || moving || performance.now() < wheeled)) goes()
      remember()
    }, { passive: true }),
    listen(el, 'touchstart', (e) => {
      if (e.touches.length !== 1) return
      touching = true
      followTouch(e, { end: () => {
        touching = false
        if (moving) goes()
      } })
    }, { passive: true }),
  ]
  return {
    lists: 0,
    atRest: (run) => { if (moving) waiting.add(run); else run() },
    stop() {
      travelling.get(el)?.done()
      letGo()
      for (const off of offs) off()
      sizes.disconnect()
      shape.disconnect()
      window.clearTimeout(quiet)
      moving = false
      if (first) first.style.marginTop = ''
      el.style.overflowAnchor = ''
      el.style.paddingBottom = ''
      stoodAt.delete(el)
      for (const run of waiting) run()
    },
  }
}
const takes = (el: HTMLElement) => {
  let holder = holders.get(el)
  if (!holder) holders.set(el, holder = hold(el))
  holder.lists++
  return () => {
    if (--holder.lists) return
    holders.delete(el)
    holder.stop()
  }
}
/** Runs `run` now, or once the list has come to rest after his hand moved it: what waits to be drawn in it. */
export const whenListRests = (list: HTMLElement, run: () => void) => {
  const holder = holders.get(scrollerOf(list))
  if (holder) holder.atRest(run)
  else run()
}

export function anchorScroll(list: HTMLElement): () => void {
  let el = scrollerOf(list), letGo = takes(el)
  // Another box scrolls it once it is long enough, or on a turned screen.
  const sizes = new ResizeObserver(() => {
    if (scrolls(el)) return
    const now = scrollerOf(list)
    if (now === el) return
    letGo()
    el = now
    letGo = takes(el)
  })
  sizes.observe(list)
  return () => {
    sizes.disconnect()
    letGo()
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
