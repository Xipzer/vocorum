// The rows of a list that change by themselves or under his press: one comes, goes, or changes its height, a part folds.
// The list has its new shape at once, so its scroll and its places are true; what he sees goes from where it stood to
// where it stands, by transform, in the time a new message glides in, and what is new comes up in its place. In one frame
// all of it leaped, and nothing said which row was which. A box that changes as a whole: card-grows.ts. A chat: follow.ts.
// Only what he sees goes: scrolled down, his rows are held (scroll-anchor.ts) and what changed above or below them just stands there.
import { useLayoutEffect, type RefObject } from 'react'
import { byTheClock, reducedMotion } from './motion.ts'
import { listen } from './perf.ts'
import { HELD, onChanged, onPlaced, scrollerOf, scrolls, stoodAt } from './scroller.ts'
import { TAP_GLIDE } from './text.ts'

/** The time and the curve of it, for what is no row and goes along. */
export const GLIDE = { duration: TAP_GLIDE.ms, easing: 'cubic-bezier(0.42, 0, 0.58, 1)' }
/** How many boxes deep a row may stand in its list. */
const DEEP = 5

/** Where one stands in its list, and its size. Pinned, or in a box that is, it stands where it is seen, whatever goes. */
type Place = { x: number; y: number; wide: number; tall: number; pinned: boolean }
type Way = { x: number; y: number }

const gliding = new Set<Element>()
/** The lists there are. One that stands in another moves its own rows: with two moving the same row, a second press on the
 *  way had it start from where it stood before the first. */
const lists = new Set<Element>()
/** So far down it is drawn off its place in the layout while it is on its way there, or stands in a row that is. */
export function glidesBy(el: Element): number {
  let by = 0
  if (gliding.size) for (let at: Element | null = el; at; at = at.parentElement) if (gliding.has(at)) by += drawnOff(at).y
  return by
}
/** Where its top stands in the layout. */
export const restTop = (el: Element) => el.getBoundingClientRect().top - glidesBy(el)
const drawnOff = (el: Element): Way => { const { m41: x, m42: y } = new DOMMatrix(getComputedStyle(el).transform); return { x, y } }
/** So far a rule of its own has it drawn off that place: a heading that makes room, a row that rises as its page comes. */
const drawnBy = (translate: string): Way => { const [x = 0, y = 0] = translate.split(' ').map((v) => (v.endsWith('px') ? parseFloat(v) : 0)); return { x, y } }
/** How far down or up a box is drawn off its place in the layout, whoever draws it there. */
export const offPlace = (el: Element) => {
  const { transform, translate } = getComputedStyle(el)
  return (transform === 'none' ? 0 : new DOMMatrix(transform).m42) + (translate === 'none' ? 0 : drawnBy(translate).y)
}
/** Where one and the box it is in stand at one moment. WebKit goes on with the glide of a page or a sheet while it is asked, by a
 *  step each ms: they are asked until none has come in between. */
const atOnce = (el: Element, box: Element) => {
  for (let was = box.getBoundingClientRect(), left = 3; ; left--) {
    const at = el.getBoundingClientRect(), edge = box.getBoundingClientRect()
    if (!left || (edge.top === was.top && edge.left === was.left)) return { at, edge }
    was = edge
  }
}
/** Where a part of `el` stands in its view, as laid out: on its way, or in a part that is, it is drawn off that. A card under
 *  another one, and a dialog that still comes in, is drawn smaller, and its rows nearer to one another than they stand. That is
 *  read each time: nothing tells when the dialog has come. */
export const placeIn = (el: HTMLElement) => {
  const wide = el.offsetWidth
  // The rows stand in the same boxes: one that is drawn in its place is asked once.
  const still = new Set<Element>()
  return (row: Element) => {
    const { at, edge } = atOnce(row, el)
    let top = (at.top - edge.top) / (Math.abs(edge.width - wide) < 1 ? 1 : edge.width / wide)
    for (let part: Element | null = row; part && part !== el; part = part.parentElement) {
      if (still.has(part)) continue
      const by = offPlace(part)
      if (by) top -= by
      else still.add(part)
    }
    return top
  }
}
const both = (a: Way, b: Way | undefined): Way => (b ? { x: a.x + b.x, y: a.y + b.y } : a)
/** How far aside it went. Where one of its sides or its middle stands it went nowhere: it only got longer or shorter. */
const aside = (left: number, wider: number) => (Math.min(Math.abs(left), Math.abs(left - wider), Math.abs(left - wider / 2)) < 1 ? 0 : left)
const NONE: Way = { x: 0, y: 0 }
/** What comes in by a CSS way of its own, a sign with its sparks, is drawn elsewhere and smaller until it has come. */
const comes = (a: Animation) => a instanceof CSSAnimation && a.playState === 'running' && a.effect instanceof KeyframeEffect && !a.effect.pseudoElement
  && a.effect.getComputedTiming().endTime !== Infinity && a.effect.getKeyframes().some((k) => 'transform' in k || 'translate' in k || 'scale' in k || 'rotate' in k)
/** What is only drawn, a picture and its parts, is one thing: they move as it has them move. */
export const isOne = (el: Element) => el.matches('button, a, svg, [aria-hidden=true]')
const goesIn = (el: Element, deep: number) => deep < DEEP && !lists.has(el) && !isOne(el)
/** What stands right in `box` is moved here: it is a list, or stands in one. */
export const movesIn = (box: Element) => {
  for (let at: Element | null = box, deep = 1; at && deep <= DEEP; at = at.parentElement, deep++) if (lists.has(at)) return true
  return false
}

export function rowsGlide(list: HTMLElement): () => void {
  lists.add(list)
  // What scrolls it: styles are read for that only while the one known does not.
  let scroller = scrollerOf(list)
  // Where each stood in the list, and how far the list was scrolled. What still comes in stands nowhere yet (null).
  let stood = new Map<Element, Place | null>(), scrolled = scroller.scrollTop, edgeAt = 0, came: Promise<unknown> | undefined, parts: Element[] = []
  // What is pinned in it, each with all that is in it: as he scrolls, that comes to stand elsewhere in the list.
  let pins: Array<{ box: Element; stand: Place[] }> = []
  // Where the list itself stands in what scrolls it, as laid out: a page can draw it off that.
  let lead = 0
  const leads = () => (scroller === list ? 0 : placeIn(scroller)(list) + scroller.scrollTop)
  // A sheet, a menu or a dialog of a row is drawn beside it in the page and lies over all of it: none of the rows. It comes and
  // stands by its own rules. Taken for a new row it faded in, the only sheets of the app that did.
  let over = new Set<Element>()
  const runs = new Map<Element, Animation>()
  const note = () => {
    if (!scrolls(scroller)) scroller = scrollerOf(list)
    let beside = false
    const start = list.getBoundingClientRect(), down = list.scrollTop, now = new Map<Element, Place | null>()
    // A dialog that still comes in is drawn smaller, and its rows nearer to one another than they stand.
    const size = start.width / parseFloat(getComputedStyle(list).width), drawn = Math.abs(size - 1) > 0.001 ? size : 1
    const coming = new Map(list.getAnimations({ subtree: true }).filter(comes).map((a) => [(a.effect as KeyframeEffect).target!, a.finished]))
    over = new Set()
    parts = []
    pins = []
    const each = (box: Element, deep: number, led: Way, pinned?: Place[]) => {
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
        const { at, edge } = beside ? atOnce(el, list) : { at: el.getBoundingClientRect(), edge: start }, pin = pinned ?? (position === 'sticky' ? [] : undefined)
        if (icon || (el instanceof HTMLElement && (at.width || at.height || at.left || at.top || el.getClientRects().length))) {
          const place = { x: (at.left - edge.left) / drawn - by.x, y: (at.top - edge.top) / drawn + down - by.y, wide: at.width / drawn, tall: at.height / drawn, pinned: !!pin }
          now.set(el, place)
          if (pin && pin !== pinned) pins.push({ box: el, stand: pin })
          pin?.push(place)
        }
        if (goesIn(el, deep)) each(el, deep + 1, by, pin)
      }
    }
    each(list, 1, NONE)
    // The page it is on is on its way itself, and WebKit goes on with that while the rows are asked: each beside the list, then.
    const { left, top } = list.getBoundingClientRect()
    if (left !== start.left || top !== start.top) {
      beside = true
      over = new Set()
      parts = []
      pins = []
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
  const offScroll = listen(document, 'scroll', (e) => {
    if (e.target !== scroller) return
    scrolled = scroller.scrollTop
    for (const { box, stand } of pins) {
      const by = placeIn(list)(box) + list.scrollTop - stand[0]!.y
      if (by) for (const place of stand) place.y += by
    }
  }, { capture: true, passive: true })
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
    const was = stood, by = scroller, at = stoodAt.get(scroller) ?? scrolled, unheard = at - scrolled, edge = edgeAt, led = lead
    note()
    watch()
    if (typed || reducedMotion() || document.hidden || !was.size) return
    // Another list altogether.
    if (![...stood.keys()].some((el) => was.has(el))) return
    const high = scroller.clientHeight
    // `y`: from the top of what he sees.
    const seen = (y: number, tall: number) => y < high && y + tall > 0
    // How far down the list what he sees begins, before and now. (Scrolled by another box from now on, it is long enough for that, it
    // stood where it was on the screen.) It is held there where a row he sees stands where it stood, or as near to that as the list's
    // top let it: less far off than it went in the list. Where he sees some and none of them does, something over it has moved it whole,
    // and that is no way of its rows.
    const held = at - led + (scroller === by ? 0 : edgeAt - edge), after = scrolled - lead, whole = Math.abs(lead - led) >= 1
    const ways = [...stood].flatMap(([el, now]) => { const old = was.get(el); return old && now?.tall && !now.pinned && seen(now.y - after, now.tall) ? [[Math.abs(old.y - held - now.y + after), whole ? 0 : Math.abs(old.y - now.y)] as const] : [] })
    const before = !ways.length || ways.some(([way, own]) => way < Math.max(HELD, own)) ? held : after
    // Where one stood. Pinned it stands where he saw it, also where he has scrolled since and that is still to be heard of.
    const stoodAs = (old: Place, now: Place) => {
      const flows = old.y - before, stays = old.y - held + unheard, to = now.y - after
      return old.pinned && Math.abs(stays - to) < Math.abs(flows - to) ? stays : flows
    }
    // One that begins above what he sees went where the first of it went that he sees, or its foot where none of it is known: one
    // that only got longer up there stands.
    const went = (el: Element, old: Place, now: Place): number => {
      const from = stoodAs(old, now), to = now.y - after
      return (from < 0 && to < 0 ? inside(el) ?? from + old.tall - to - now.tall : from - to)
    }
    const inside = (box: Element): number | undefined => {
      for (const el of box.children) {
        const old = was.get(el), now = stood.get(el)
        if (!old || !now) { if (goesIn(el, 0)) { const by = inside(el); if (by !== undefined) return by } continue }
        if (seen(stoodAs(old, now), old.tall) && seen(now.y - after, now.tall)) return went(el, old, now)
      }
    }
    // It went past one he sees, from or to where he sees nothing.
    const past = (el: Element, from: number, to: number) => [...el.parentElement!.children].some((other) => {
      const old = was.get(other), now = stood.get(other)
      return other !== el && old && now && seen(stoodAs(old, now), old.tall) && seen(now.y - after, now.tall) && (stoodAs(old, now) - from) * (now.y - after - to) < 0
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
        const mine = off.get(el), off_ = both(drawn, mine), from = stoodAs(old, now) + off_.y, to = now.y - after, y = from - to - led.y
        // What finds no room in its line any more, or finds it again, stands somewhere else in the other: it goes there from where
        // it stood. Within its line it is moved at once, by words beside it or a pointer that rests there, which no change tells.
        const x = Math.abs(y) >= 1 || Math.abs(mine?.x ?? 0) >= 1 ? aside(old.x + off_.x - now.x - led.x, now.wide - old.wide) : 0
        // It was in view where it stood, or is where it sets off: that is elsewhere where the list was moved whole.
        const moved = Math.abs(y) >= 1 || Math.abs(x) >= 1, saw = seen(from, old.tall) || seen(from + before - held, old.tall), sees = seen(to, now.tall)
        let goes = moved && (saw || sees) && !holds(el)
        if (goes && from < 0 && to < 0 && Math.abs(went(el, old, now) + off_.y - (from - to)) >= 1) goes = false
        // Its foot stands: it got shorter or longer over what stands in it, as under a fold he has pressed. Its parts go by themselves.
        // (As tall as before it is only on its way still, from a change just now.)
        if (goes && el.childElementCount && !isOne(el) && Math.abs(old.tall - now.tall) >= 1 && Math.abs(stoodAs(old, now) + old.tall - to - now.tall) < 1) goes = false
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

/** `list` is drawn, or another one in its place, as `of` changes. After useOtherList, whose place it reads. */
export function useRowsGlide(list: RefObject<HTMLElement | null>, of: unknown = null) {
  useLayoutEffect(() => (list.current ? rowsGlide(list.current) : undefined), [of])
}
