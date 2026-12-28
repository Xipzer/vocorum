// The rows of a list that change by themselves or under his press: one comes, goes, or changes its height, a part folds.
// The list has its new shape at once, so its scroll and its places are true; what he sees goes from where it stood to
// where it stands, by transform, in the time a new message glides in, and what is new comes up in its place. In one frame
// all of it leaped, and nothing said which row was which. A box that changes as a whole: card-grows.ts. A chat: follow.ts.
// Only what he sees goes: scrolled down, his rows are held (scroll-anchor.ts) and what changed above or below them just stands there.
import { useLayoutEffect, type RefObject } from 'react'
import { byTheClock, reducedMotion } from './motion.ts'
import { listen } from './perf.ts'
import { onChanged, onPlaced, scrollerOf, scrolls, stoodAt } from './scroller.ts'
import { TAP_GLIDE } from './text.ts'

/** The time and the curve of it, for what is no row and goes along. */
export const GLIDE = { duration: TAP_GLIDE.ms, easing: 'cubic-bezier(0.42, 0, 0.58, 1)' }
/** How many boxes deep a row may stand in its list. */
const DEEP = 5

/** Where one stands in its list, and its size. Pinned, it stands where it is seen, whatever goes. */
type Place = { x: number; y: number; wide: number; tall: number; pinned: boolean }
type Way = { x: number; y: number }

const gliding = new Set<Element>()
/** The lists there are. One that stands in another moves its own rows: with two moving the same row, a second press on the
 *  way had it start from where it stood before the first. */
const lists = new Set<Element>()
/** Where its top stands in the layout: what is on its way there, or stands in a row that is, is drawn off that place. */
export function restTop(el: Element): number {
  let top = el.getBoundingClientRect().top
  if (gliding.size) for (let at: Element | null = el; at; at = at.parentElement) if (gliding.has(at)) top -= drawnOff(at).y
  return top
}
const drawnOff = (el: Element): Way => { const { m41: x, m42: y } = new DOMMatrix(getComputedStyle(el).transform); return { x, y } }
/** So far a rule of its own has it drawn off that place: a heading that makes room, a row that rises as its page comes. */
const drawnBy = (translate: string): Way => { const [x = 0, y = 0] = translate.split(' ').map((v) => (v.endsWith('px') ? parseFloat(v) : 0)); return { x, y } }
/** How far down or up a box is drawn off its place in the layout, whoever draws it there. */
const offPlace = (el: Element) => drawnOff(el).y + drawnBy(getComputedStyle(el).translate).y
const both = (a: Way, b: Way | undefined): Way => (b ? { x: a.x + b.x, y: a.y + b.y } : a)
/** How far aside it went. Where one of its sides or its middle stands it went nowhere: it only got longer or shorter. */
const aside = (left: number, wider: number) => (Math.min(Math.abs(left), Math.abs(left - wider), Math.abs(left - wider / 2)) < 1 ? 0 : left)
const NONE: Way = { x: 0, y: 0 }
/** What comes in by a CSS way of its own, a sign with its sparks, is drawn elsewhere and smaller until it has come. */
const comes = (a: Animation) => a instanceof CSSAnimation && a.playState === 'running' && a.effect instanceof KeyframeEffect && !a.effect.pseudoElement
  && a.effect.getComputedTiming().endTime !== Infinity && a.effect.getKeyframes().some((k) => 'transform' in k || 'translate' in k || 'scale' in k || 'rotate' in k)
/** What is only drawn, a picture and its parts, is one thing: they move as it has them move. */
const goesIn = (el: Element, deep: number) => deep < DEEP && !lists.has(el) && !el.matches('button, a, svg, [aria-hidden=true]')

export function rowsGlide(list: HTMLElement): () => void {
  lists.add(list)
  // What scrolls it: styles are read for that only while the one known does not.
  let scroller = scrollerOf(list)
  // Where each stood in the list, and how far the list was scrolled. What still comes in stands nowhere yet (null).
  let stood = new Map<Element, Place | null>(), scrolled = scroller.scrollTop, edgeAt = 0, came: Promise<unknown> | undefined, parts: Element[] = []
  // Where the list itself stands in what scrolls it, as laid out: a page can draw it off that.
  let drawn = 1, lead = 0
  const leads = () => {
    if (scroller === list) return 0
    let top = (list.getBoundingClientRect().top - scroller.getBoundingClientRect().top) / drawn + scroller.scrollTop
    for (let box: Element | null = list; box && box !== scroller; box = box.parentElement) top -= offPlace(box)
    return top
  }
  // A sheet, a menu or a dialog of a row is drawn beside it in the page and lies over all of it: none of the rows. It comes and
  // stands by its own rules. Taken for a new row it faded in, the only sheets of the app that did.
  let over = new Set<Element>()
  const runs = new Map<Element, Animation>()
  const note = () => {
    if (!scrolls(scroller)) scroller = scrollerOf(list)
    let edge = list.getBoundingClientRect(), beside = false
    const start = edge, down = list.scrollTop, now = new Map<Element, Place | null>()
    // A dialog that still comes in is drawn smaller, and its rows nearer to one another than they stand.
    const size = edge.width / parseFloat(getComputedStyle(list).width)
    drawn = Math.abs(size - 1) > 0.001 ? size : 1
    const coming = new Map(list.getAnimations({ subtree: true }).filter(comes).map((a) => [(a.effect as KeyframeEffect).target!, a.finished]))
    over = new Set()
    parts = []
    const each = (box: Element, deep: number, led: Way) => {
      for (const el of box.children) {
        parts.push(el)
        const { position, translate } = getComputedStyle(el)
        if (position === 'fixed') { over.add(el); continue }
        if (coming.has(el)) { now.set(el, null); continue }
        // Its place in the layout, also while some are on their way: what folds or grows meanwhile moves the others by itself.
        // Asked right beside its box: WebKit goes on with a glide between the two.
        const by = both(both(led, gliding.has(el) ? drawnOff(el) : undefined), drawnBy(translate))
        // A box that is only its rows (display: contents) has no place of its own; one without a height has, with all that hangs
        // out of it (the count of linked sessions, which lies over the row before it). An icon that is turned keeps its turn,
        // which the glide would take from it.
        const icon = el.localName === 'svg' && el.getBoundingClientRect().height > 0 && (gliding.has(el) || getComputedStyle(el).transform === 'none')
        if (beside) edge = list.getBoundingClientRect()
        const at = el.getBoundingClientRect()
        if (icon || (el instanceof HTMLElement && (at.width || at.height || at.left || at.top || el.getClientRects().length))) now.set(el, { x: (at.left - edge.left) / drawn - by.x, y: (at.top - edge.top) / drawn + down - by.y, wide: at.width / drawn, tall: at.height / drawn, pinned: position === 'sticky' })
        if (goesIn(el, deep)) each(el, deep + 1, by)
      }
    }
    each(list, 1, NONE)
    // The page it is on is on its way itself, and WebKit goes on with that while the rows are asked: each beside the list, then.
    const { left, top } = list.getBoundingClientRect()
    if (left !== start.left || top !== start.top) {
      beside = true
      over = new Set()
      parts = []
      now.clear()
      each(list, 1, NONE)
    }
    stood = now
    scrolled = scroller.scrollTop
    edgeAt = scroller.getBoundingClientRect().top
    lead = leads()
    const all = came = Promise.allSettled(coming.values())
    if (coming.size) void all.then(() => { if (!away && came === all) note() })
  }
  note()
  const sizes = new ResizeObserver(note)
  // Each part of a row too: what folds or grows in there moves the others beside it, and the row can stay as high as it was.
  // (Only what came or went: all of them watched anew are all told of anew.)
  let watched = new Set<Element>()
  const watch = () => {
    const now = new Set([list, ...parts])
    for (const el of watched) if (!now.has(el)) sizes.unobserve(el)
    for (const el of now) if (!watched.has(el)) sizes.observe(el)
    watched = now
  }
  watch()
  // Heard at the page: another box can scroll the list from one moment to the next.
  const offScroll = listen(document, 'scroll', (e) => { if (e.target === scroller) scrolled = scroller.scrollTop }, { capture: true, passive: true })
  const offPlaced = onPlaced((el) => { if (el === scroller) note() })
  // Something over it can have moved it whole. (After what changed in the list itself has been seen to: that is told from where it stood until then.)
  const offChanged = onChanged((el) => { if (el === scroller) queueMicrotask(() => queueMicrotask(() => { if (!away) lead = leads() })) })
  // Words he writes find other rows: those are there at once.
  let typed = false
  const types = () => { typed = true; setTimeout(() => { typed = false }) }
  document.addEventListener('input', types, true)
  const run = (el: Element, frames: Keyframe[]) => {
    const a = el.animate(frames, GLIDE)
    runs.set(el, a)
    gliding.add(el)
    a.onfinish = a.oncancel = () => { if (runs.get(el) === a) { runs.delete(el); gliding.delete(el) } }
  }
  const changed = () => {
    // Each on its way is seen off its place by so much; from there it goes on.
    const off = byTheClock([...runs.values()], () => new Map([...runs.keys()].map((el) => [el, drawnOff(el)])))
    for (const [el, a] of runs) {
      a.onfinish = a.oncancel = null
      a.cancel()
      gliding.delete(el)
    }
    runs.clear()
    const was = stood, by = scroller, at = stoodAt.get(scroller) ?? scrolled, edge = edgeAt, led = lead
    note()
    watch()
    if (typed || reducedMotion() || document.hidden || !was.size) return
    // Another list altogether.
    if (![...stood.keys()].some((el) => was.has(el))) return
    const high = scroller.clientHeight
    // `y`: from the top of what he sees.
    const seen = (y: number, tall: number) => y < high && y + tall > 0
    // How far down the list what he sees begins, before and now. (Scrolled by another box from now on, it is long enough for that, it
    // stood where it was on the screen.) It is held there where a row he sees stands where it stood. Where none does, something over
    // it has moved it whole, and that is no way of its rows.
    const held = at - led + (scroller === by ? 0 : edgeAt - edge), after = scrolled - lead
    const stands = held === after || [...stood].some(([el, now]) => { const old = was.get(el); return old && now && !now.pinned && seen(now.y - after, now.tall) && Math.abs(old.y - held - now.y + after) < 1 })
    const before = stands ? held : after
    // One that begins above what he sees went where the first of it went that he sees: one that only got longer up there stands.
    const went = (box: Element): number | undefined => {
      for (const el of box.children) {
        const old = was.get(el), now = stood.get(el)
        if (!old || !now) { if (goesIn(el, 0)) { const by = went(el); if (by !== undefined) return by } continue }
        const from = old.y - before, to = now.y - after
        if (!seen(from, old.tall) || !seen(to, now.tall)) continue
        return (from < 0 && to < 0 ? went(el) : undefined) ?? from - to
      }
    }
    // It went past one he sees, from or to where he sees nothing.
    const past = (el: Element, from: number, to: number) => [...el.parentElement!.children].some((other) => {
      const old = was.get(other), now = stood.get(other)
      return other !== el && old && now && seen(old.y - before, old.tall) && seen(now.y - after, now.tall) && (old.y - before - from) * (now.y - after - to) < 0
    })
    // What holds an open sheet does not move, its rows go by themselves: it would take the sheet along, as the box it is in.
    const holds = (el: Element) => [...over].some((sheet) => el.contains(sheet))
    const go = (box: Element, deep: number, led: Way, drawn: Way) => {
      for (const el of box.children) {
        if (over.has(el)) continue
        const old = was.get(el), now = stood.get(el)
        if (now === undefined) {
          if (goesIn(el, deep)) go(el, deep + 1, led, drawn)
          continue
        }
        if (!now || old === null) continue
        if (old === undefined) {
          if (seen(now.y - after, now.tall) && !holds(el)) run(el, [{ opacity: 0 }, {}])
          continue
        }
        const mine = off.get(el), off_ = both(drawn, mine), from = old.y - before + off_.y, to = now.y - after, y = from - to - led.y
        // What finds no room in its line any more, or finds it again, stands somewhere else in the other: it goes there from where
        // it stood. Within its line it is moved at once, by words beside it or a pointer that rests there, which no change tells.
        const x = Math.abs(y) >= 1 || Math.abs(mine?.x ?? 0) >= 1 ? aside(old.x + off_.x - now.x - led.x, now.wide - old.wide) : 0
        const moved = Math.abs(y) >= 1 || Math.abs(x) >= 1, saw = seen(from, old.tall), sees = seen(to, now.tall)
        let goes = moved && (saw || sees) && !holds(el)
        if (goes && from < 0 && to < 0) { const by = went(el); if (by !== undefined && Math.abs(by + off_.y - (from - to)) >= 1) goes = false }
        if (goes && saw !== sees && past(el, from, to)) {
          if (sees) run(el, [{ opacity: 0 }, {}])
          continue
        }
        if (goes) run(el, [{ transform: `translate(${x}px, ${y}px)` }, { transform: 'none' }])
        if (goesIn(el, deep)) go(el, deep + 1, moved && !goes ? led : both(led, { x, y }), off_)
      }
    }
    go(list, 1, NONE, NONE)
  }
  let away = false
  // Once a box in it that grows (card-grows.ts) has its height of before again: that one takes the rows along by itself.
  const changes = new MutationObserver(() => queueMicrotask(() => { if (!away) changed() }))
  changes.observe(list, { childList: true, characterData: true, subtree: true })
  return () => {
    away = true
    lists.delete(list)
    changes.disconnect()
    sizes.disconnect()
    offScroll()
    offPlaced()
    offChanged()
    document.removeEventListener('input', types, true)
    for (const [el, a] of [...runs]) { a.cancel(); gliding.delete(el) }
  }
}

/** `list` is drawn, or another one in its place, as `of` changes. After useScrollAnchor, whose place it reads. */
export function useRowsGlide(list: RefObject<HTMLElement | null>, of: unknown = null) {
  useLayoutEffect(() => (list.current ? rowsGlide(list.current) : undefined), [of])
}
