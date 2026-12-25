// How each stroke over a list went, for the recorder (telemetry.ts): a wheel's or a trackpad's, or a finger's,
// from its first move to the list's last scroll, and what happened to the list on the way. A glide that
// runs out ends slowly; one that is cut ends at speed, and what came just before says by what. Only a real
// iPad runs a real trackpad's glide, and nothing in a page can ask the system why it ended.
//
// Watched only between a stroke's start and its end. The list's size comes from an observer and its place from
// its own scroll events, so no layout is forced while it moves.

import { listen, type MoveEvents } from './perf.ts'
import { fits } from './window-fits.ts'

/** What happened to a list while it moved: its place written by the app (`write`), its content or itself another height
 *  (`height`, `pane`), rows put in or taken out (`rows`), what lay under the pointer taken out (`under`), one of its own
 *  attributes or one around it changed, the input refused (`refused`), or his hand again (`next`). `across`: the pointer
 *  lay on something that scrolls sideways. */
export const WHYS = ['write', 'height', 'pane', 'rows', 'under', 'around', 'refused', 'next', 'across', 'class', 'style', 'data-scrolling', 'data-wheeling', 'data-prepending', 'data-held', 'data-lit-waits', 'attribute'] as const
export type Why = (typeof WHYS)[number]
/** `a`: ms from the list's last scroll to the last time it happened (below 0: before it). `c`: how often. `stack`: of that write. */
export type Cause = { w: Why; a: number; c: number; stack?: string }
/** `c`: moves of the hand. `ask`: px they asked for, `dx`: sideways (a stroke that asks only for that moves no list). `dy`: px the list went. `wait`: ms to its first scroll. `ms`: to its last. `tail`: from the
 *  hand's last move to that (below 0: the hand went on and the list did not). `sp`: its speed then, px/ms. `moves`: its scrolls. `up`, `down`: px left above and below. */
export type Stroke = { k: 'wheel-stroke' | 'touch-stroke'; at: number; list: Element; c: number; ask: number; dx: number; dy: number; wait?: number; ms: number; tail: number; sp: number; moves: number; up: number; down: number; fine: 0 | 1; by: Cause[] }

// Wheel events this far apart belong to two strokes; a list this long without a scroll or a move is at rest.
const APART = 100
const REST = 150
// A change is told to the page up to this long after the scroll it ended.
const AFTER = 50
const MOST = 60

type Run = { k: Stroke['k']; list: HTMLElement; target: Element; at: number; hand: number; c: number; ask: number; dx: number; from: number; places: { t: number; top: number }[]; seen: Map<Why, { t: number; stack?: string }[]>; count: Map<Why, number>; timer: number; off: () => void }

function listUnder(target: Element) {
  let across = false
  for (let el: Element | null = target; el; el = el.parentElement) {
    if (!(el instanceof HTMLElement)) continue
    const tall = el.scrollHeight > el.clientHeight, wide = el.scrollWidth > el.clientWidth
    if (!tall && !wide) continue
    const style = getComputedStyle(el)
    if (tall && /auto|scroll/.test(style.overflowY)) return { list: el, across }
    if (wide && /auto|scroll/.test(style.overflowX)) across = true
  }
  return null
}

/** Watches every list. Returns what stops it, and what forgets the stroke under way. */
export function watchStrokes(tell: (s: Stroke) => void) {
  let run: Run | null = null
  // Where each list was last seen: the system moves a list before it tells the page of the wheel that did it.
  const tops = new WeakMap<Element, number>()
  const note = (why: Why, t = performance.now(), stack?: string) => {
    if (!run) return
    run.count.set(why, (run.count.get(why) ?? 0) + 1)
    const seen = run.seen.get(why) ?? []
    if (seen.length === MOST) seen.shift()
    seen.push({ t, ...(stack && { stack }) })
    run.seen.set(why, seen)
  }
  const forget = () => {
    if (!run) return
    window.clearTimeout(run.timer)
    run.off()
    run = null
  }
  const end = () => {
    const r = run
    if (!r) return
    forget()
    const last = r.places.at(-1), before = r.places.at(-2), rest = last?.t ?? r.hand
    const by = [...r.seen].flatMap(([w, seen]) => {
      const at = seen.findLast((s) => s.t <= rest + AFTER)
      return at ? [{ w, a: Math.round(at.t - rest), c: r.count.get(w)!, ...(at.stack && { stack: at.stack }) }] : []
    })
    const { scrollTop, scrollHeight, clientHeight } = r.list
    tell({
      k: r.k, at: r.at, list: r.list, c: r.c, ask: Math.round(r.ask), dx: Math.round(r.dx), dy: Math.round((last?.top ?? r.from) - r.from),
      ...(r.places[0] && { wait: Math.round(r.places[0].t - r.at) }), ms: Math.round(rest - r.at), tail: Math.round(rest - r.hand),
      sp: last && before && last.t > before.t ? (last.top - before.top) / (last.t - before.t) : 0,
      moves: r.places.length, up: Math.round(scrollTop), down: Math.round(scrollHeight - clientHeight - scrollTop), fine: fits('(pointer: fine)') ? 1 : 0, by,
    })
  }
  const later = () => {
    if (!run) return
    window.clearTimeout(run.timer)
    run.timer = window.setTimeout(end, REST)
  }
  const begin = (k: Run['k'], target: Element, at: number) => {
    if (run) {
      note('next', at)
      end()
    }
    const under = listUnder(target)
    if (!under) return
    const { list } = under
    const attributes = new MutationObserver((changes) => {
      for (const { target: on, attributeName: name } of changes) note(on !== list ? 'around' : (WHYS as readonly string[]).includes(name!) ? name as Why : 'attribute')
    })
    for (let el: Element | null = list; el; el = el.parentElement) attributes.observe(el, { attributes: true })
    const rows = new MutationObserver(() => {
      note('rows')
      if (run && !run.target.isConnected && !run.count.has('under')) note('under')
    })
    rows.observe(list, { childList: true, subtree: true })
    // Its first word is no change, unless the size is another by then.
    const known = new Map([list, ...list.children].map((el) => [el, el.getBoundingClientRect().height]))
    const sizes = new ResizeObserver((entries) => {
      for (const { target: el } of entries) {
        const { height } = el.getBoundingClientRect()
        if (Math.abs(height - known.get(el)!) < 0.5) continue
        known.set(el, height)
        note(el === list ? 'pane' : 'height')
      }
    })
    for (const el of known.keys()) sizes.observe(el)
    run = {
      k, list, target, at, hand: at, c: 0, ask: 0, dx: 0, from: tops.get(list) ?? list.scrollTop, places: [], seen: new Map(), count: new Map(), timer: 0,
      off: () => { attributes.disconnect(); rows.disconnect(); sizes.disconnect() },
    }
    if (under.across) note('across', at)
    later()
  }

  let finger: { x: number; y: number; target: Element; moved?: true } | null = null
  const heard = { capture: true, passive: true }
  const offs: Array<() => void> = []
  const on = <K extends keyof MoveEvents>(type: K, fn: (e: MoveEvents[K]) => void) => void offs.push(listen(document, type, fn, heard))
  const moved = (at: number, ask: number, dx: number, e: Event) => {
    if (!run) return
    run.hand = at
    run.c++
    run.ask += ask
    run.dx += dx
    later()
    // Whether the app refused it is known once every listener has had it.
    if (e.cancelable) window.setTimeout(() => { if (e.defaultPrevented) note('refused', at) })
  }
  on('wheel', (e) => {
    if (e.ctrlKey || (!e.deltaY && !e.deltaX) || !(e.target instanceof Element)) return
    if (!run || run.k !== 'wheel-stroke' || e.timeStamp - run.hand > APART) begin('wheel-stroke', e.target, e.timeStamp)
    moved(e.timeStamp, e.deltaY, e.deltaX, e)
  })
  on('touchstart', (e) => {
    // A finger laid on a list that glides stops it, also when it then does not move.
    note('next', e.timeStamp)
    const t = e.touches[0]
    finger = e.touches.length === 1 && t && e.target instanceof Element ? { x: t.clientX, y: t.clientY, target: e.target } : null
  })
  on('touchmove', (e) => {
    const t = e.touches[0]
    if (!finger || !t || e.touches.length !== 1) return
    if (!finger.moved) begin('touch-stroke', finger.target, e.timeStamp)
    finger.moved = true
    moved(e.timeStamp, finger.y - t.clientY, finger.x - t.clientX, e)
    finger.x = t.clientX
    finger.y = t.clientY
  })
  const lifted = () => { finger = null }
  on('touchend', lifted)
  on('touchcancel', lifted)
  on('scroll', (e) => {
    if (!(e.target instanceof Element)) return
    const top = e.target.scrollTop
    tops.set(e.target, top)
    if (e.target !== run?.list) return
    run!.places.push({ t: e.timeStamp, top })
    later()
  })

  // Who writes a place is asked at the element itself: a list has several writers, and one nobody thought of is the one looked for.
  const wrote = (el: Element) => { if (run && (el === run.list || run.list.contains(el))) note('write', undefined, new Error().stack) }
  const own = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollTop')!
  Object.defineProperty(Element.prototype, 'scrollTop', { ...own, set(this: Element, top: number) { wrote(this); own.set!.call(this, top) } })
  offs.push(() => Object.defineProperty(Element.prototype, 'scrollTop', own))
  for (const name of ['scroll', 'scrollTo', 'scrollBy', 'scrollIntoView'] as const) {
    const was = Object.getOwnPropertyDescriptor(Element.prototype, name)!
    Object.defineProperty(Element.prototype, name, { ...was, value(this: Element, ...args: unknown[]) { wrote(this); return (was.value as (...a: unknown[]) => unknown).apply(this, args) } })
    offs.push(() => Object.defineProperty(Element.prototype, name, was))
  }
  return { forget, stop: () => { forget(); for (const off of offs) off() } }
}
