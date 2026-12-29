// Every box that scrolls (a list, a page, a sheet, a dialog) keeps what the reader looks at where it is when something in it
// changes by itself. Chromium anchors scrolling by itself; WebKit (the Mac and iPhone apps) does not, so this does it the same
// way on both. No page asks for it: a box is held from his first scroll of it or press in it on, for as long as it is there.
// - The anchors are the first rows at least partly in view, and where their tops sat. When anything in the box changes (a row
//   arrives, leaves or grows), the scroll moves by as much as the first of them did, so it stays put on screen: what changes
//   above it takes nothing along; what changes in view leaves all above that where it is, and what is below gives way. One that
//   went past another (a thread that rose in its list) went there on its own, and the next is asked. While he presses on
//   something, that alone is the anchor. It still is for a moment after the click, where something above it goes: a page picked in the
//   list at the side of Settings stays under his pointer as the parts of the one before it fold. What comes above it ("Show more") is
//   what he pressed it for. A button that became something else ("Make a code") is none any more, and what was round it never was.
// - A row leaving near the end cannot pull the view up under the reader: room is kept at the foot, before the browser fits the
//   list to its new end. Only as much as holds what is in view where it is, and none where something in the box takes its size from
//   what that leaves (it would shrink with it, and ask for more). It gets less by as much as he scrolls away from it, and none
//   comes back.
// - At another width (a phone turned, a window drawn wider) rows wrap anew, and the first ones in view are others: from then on
//   those of where he last went himself are the anchors. So a phone turned back shows what it showed. A page that draws its rows
//   another way for that width has other boxes there: they are known by their words.
// - While it is on its way, by his hand or as it goes on from there, nobody else writes its place.
// Mutation and resize callbacks both run before the next paint, so a correction never shows.
// Nothing is held where that would be wrong:
// - in a chat, and in an agent's words as they come in: they follow their end by rules of their own (follow.ts);
// - in a log at its end (role="log"): its page keeps the newest line in view;
// - in a file of the Workspace (data-keeps-place): its reader knows his place by its words, its page or its row (item-places.ts);
// - in a field: its browser keeps the caret in view;
// - in code or a table that only scrolls sideways: nothing in it goes up or down;
// - in a box that scrolls in another, by that other: it is one row there, and has a hold of its own;
// - at the very top of a list, and in one that only gives under his finger: what comes in first is meant to be seen;
// - while it is pulled past an end: it springs back to where it was, and that is no scroll of his;
// - where somebody gives it a place (a jump, the arrow keys, a page that goes on its way): that is the new one to hold.

import { useLayoutEffect, useRef, type RefObject } from 'react'
import { followsByItself, MOMENT } from './follow.ts'
import { followTouch, SLOP } from './gesture.ts'
import { reducedMotion } from './motion.ts'
import { listen } from './perf.ts'
import { GLIDE, glidesBy, placeIn } from './rows-glide.ts'
import { changedAbove, changedIn, GIVE, offTop, placed, putRight, roomIn, scrollerOf, scrolls, stoodAt } from './scroller.ts'
import { CONTROL } from './stray-selection.ts'

// A scrollTop correction cancels a native smooth scroll, even if it only
// adjusts for one inserted row. While travelling, remember instead of moving.
const travelling = new WeakMap<Element, { done: () => void; over: Promise<void> }>()
// A list's own run (its top, a jump, the New line) is on its way: no other writer moves it meanwhile.
export const travellingList = (el: Element) => travelling.has(el)
/** That run's end, for what must wait for it. */
export const travelOver = (el: Element) => travelling.get(el)?.over
/** `el` sets out on such a run. `stop`: what ends with it, by itself or as he presses or scrolls. */
function setsOut(el: Element, stop: () => void) {
  travelling.get(el)?.done()
  const listeners = new AbortController(), interrupt = { signal: listeners.signal, capture: true, passive: true }
  let ended = () => {}
  const over = new Promise<void>((resolve) => { ended = resolve })
  const done = () => {
    stop()
    listeners.abort()
    travelling.delete(el)
    ended()
  }
  travelling.set(el, { done, over })
  document.addEventListener('pointerdown', done, interrupt)
  listen(document, 'wheel', done, interrupt)
  document.addEventListener('keydown', done, interrupt)
  return { done, signal: listeners.signal }
}
export function scrollList(el: Element, run: () => void, target?: Element) {
  let timer: number, frame = 0
  const { done, signal } = setsOut(el, () => {
    clearTimeout(timer)
    cancelAnimationFrame(frame)
  })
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
  el.addEventListener('scrollend', stopped, { signal })
  listen(el, 'scroll', moving, { signal, passive: true })
  moving()
  run()
}

/** What his press made (a code where its button stood at the foot of a page, a form) is seen whole: its page goes there by the least
 *  way, and no way at all where it is. Of one that is taller than the view he sees the top. It goes by the clock of what grows round it
 *  (card-grows.ts): both set off with the same frame, so all he sees goes in one move, and the page is never too short for it on its way. */
export function showWhole(made: HTMLElement) {
  const box = scrollerOf(made)
  // A chat goes to its end by rules of its own. And he may have gone on from there before it came.
  if (hasOwn(box) || holders.get(box)?.inHand()) return
  // What went or came over it in the same step is made up for first.
  putRight.get(box)?.()
  made.dataset['made'] = ''
  const { scrollMarginTop, scrollMarginBottom, backgroundColor, paddingBottom } = getComputedStyle(made), top = placeIn(box)(made) - box.clientTop
  // It ends with its last part, or with its ground.
  const past = top + made.offsetHeight - (/, 0\)$/.test(backgroundColor) ? px(paddingBottom) : 0) - box.clientHeight
  if (top > -1 && past < 1) return
  const toTop = top - px(scrollMarginTop), toFoot = past + px(scrollMarginBottom), from = box.scrollTop
  const way = top < 0 ? toTop : Math.max(0, Math.min(toTop, toFoot)), to = Math.max(0, Math.min(roomIn(box), Math.round(from + way)))
  if (Math.abs(to - from) < 1) return
  if (reducedMotion() || document.hidden) return void (box.scrollTop = to)
  const clock = new Animation(new KeyframeEffect(null, null, GLIDE))
  let frame = 0
  const { done } = setsOut(box, () => { cancelAnimationFrame(frame); clock.cancel() })
  const step = () => {
    const { progress } = clock.effect!.getComputedTiming()
    box.scrollTop = from + (to - from) * (progress ?? 1)
    if (progress !== null) return void (frame = requestAnimationFrame(step))
    done()
    // Something came in over it on the way, or it got longer yet.
    if (made.isConnected) showWhole(made)
  }
  clock.play()
  frame = requestAnimationFrame(step)
}

/** So much of `part` lies past the foot of its list, as far as that can go up for it with the first line of `part` in view. */
export const pastFoot = (part: Element, list: Element) => {
  const { top, bottom } = part.getBoundingClientRect(), view = list.getBoundingClientRect()
  return Math.min(bottom - view.bottom, top - view.top)
}
/** What his press opens in a list (Fold.tsx) is seen whole in each step of its way: `part` comes up as it grows. What folds over it in
 *  the same step is made up for first, or it went up by that too. */
export function growsInSight(part: Element, list: HTMLElement) {
  const holder = holders.get(list)
  if (travelling.has(list) || holder?.inHand()) return
  putRight.get(list)?.(true)
  const by = pastFoot(part, list)
  if (by <= 0) return
  if (holder) holder.goes(by)
  else list.scrollTop += by
}

type Mark = { row: Element; top: number; /** What stood right over it, and over each box it is in. */ over: Element[] }
type Holder = {
  scrolled: () => void
  heard: (records: MutationRecord[]) => void
  /** What he presses in it, until null. */
  press: (row: Element | null) => void
  /** What he has just clicked in it, or the part of that under his pointer. */
  clicked: (part: Element) => void
  /** He moves it, or it goes on from there. */
  inHand: () => boolean
  /** It goes by so much, and what is held in it is held where it stands then. */
  goes: (by: number) => void
  /** What is in it is another list from now on. */
  again: () => void
  atRest: (run: () => void) => void
}
const holders = new WeakMap<Node, Holder>()
const CHAT = '.chat-history', OWN = `${CHAT}, textarea, [contenteditable], [data-keeps-place]`
const hasOwn = (el: Element) => followsByItself(el) || el.matches(OWN)
/** A log keeps its newest line in view by itself. It stands at its end within this, as Logs.tsx has it. */
const LOG = '[role="log"]', LOG_END = 24
/** Of all that is in it, the box around it sees none: it is one row there. */
const scrollsItself = (el: Element) => /auto|scroll/.test(getComputedStyle(el).overflowY)
/** Code, a wide table: only sideways. */
const sideways = (el: Element) => el.scrollWidth > el.clientWidth && !scrolls(el)
/** He has gone down it. One that fits only gives under his finger: that springs back, and is no way down. */
const goneDown = (el: Element) => offTop(el) && scrolls(el)
// What changes in them is told to one observer, made as the page starts: observers are told in the order they were made, and any that
// asks for a size before a list has its room has the browser fit the list's place, which ends a glide there and then.
const tell = (records: MutationRecord[]) => {
  const all = new Map<Holder, MutationRecord[]>()
  for (const record of records) for (let box: Node | null = record.target; box; box = box.parentNode) {
    const holder = holders.get(box), told = holder && all.get(holder)
    if (told) told.push(record)
    else if (holder) all.set(holder, [record])
  }
  for (const [holder, own] of all) holder.heard(own)
}
const shape = typeof document === 'undefined' ? undefined : new MutationObserver(tell)
const away = new WeakSet<Element>()
const isAway = (el: Element) => { for (let box: Element | null = el; box; box = box.parentElement) if (away.has(box)) return true; return false }
/** `pane` lies under another from now on, out of his sight, or is in front again (pane-rest.ts). No list in it has room at its foot
 *  meanwhile: that holds what he sees, and he would come back to an empty band. */
export function paneAway(pane: Element, on: boolean) {
  if (!on) return void away.delete(pane)
  away.add(pane)
  for (const { id, effect } of pane.getAnimations({ subtree: true })) if (id === ROOM && effect instanceof KeyframeEffect) {
    for (let box = effect.target; box; box = box.parentElement) holders.get(box)?.again()
  }
}
const holderOf = (el: HTMLElement) => {
  let holder = holders.get(el)
  if (!holder && !hasOwn(el) && scrollsItself(el) && !sideways(el)) holders.set(el, holder = hold(el))
  return holder
}
/** The click a lift makes comes a moment after it, and must still find what was pressed. */
export const CLICK_MS = 120
/** So long after a click, and after the last that it took away, what he pressed stays where it is as something above it goes. */
const WAKE_MS = 1000
// The boxes his finger is on, and what he rolled with a wheel or two fingers (held weakly, or a chat he left stays in memory
// with all its rows until the next roll), and when.
let under: ReadonlySet<EventTarget> = new Set(), rolled: WeakRef<Node> | undefined, rolledAt = -Infinity
const inHand = (el: Element) => under.has(el) || (performance.now() - rolledAt < MOMENT && el.contains(rolled?.deref() ?? null))

/** It stays by itself, over the rows, and holds none of them. */
const pinned = (row: Element, list: Element) => {
  for (let part: Element | null = row; part && part !== list; part = part.parentElement) if (/sticky|fixed/.test(getComputedStyle(part).position)) return true
  return false
}
const precedes = (a: Element, b: Element) => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0
/** It stands under all it stood under, and over the others: what moved it came or went there, and it went nowhere on its own. */
const inOrder = ({ row, over }: Mark, i: number, marks: Mark[]) =>
  over.every((other) => !other.isConnected || precedes(other, row))
  && marks.every(({ row: other }, n) => n === i || (n < i ? precedes(other, row) : precedes(row, other)))

/** What is drawn no more, a sign that shows only while his pointer is on its row, has no place. */
const isThere = ({ row }: Mark) => row.isConnected && row.getClientRects().length > 0

const says = (control: Element) => `${control.localName} ${control.getAttribute('role')} ${(control.getAttribute('aria-label') ?? control.textContent!).trim()}`
/** What he pressed is gone: the same control drawn anew came in with the change that took it, and no second one like it. */
const drawnAgain = ({ row }: Mark, records: MutationRecord[]) => {
  const same = new Set([...cameIn(records)].flatMap((box) => [box, ...box.querySelectorAll(row.localName)]).filter((one) => says(one) === says(row)))
  return same.size === 1 ? [...same][0] : undefined
}

/** How tall the rows are that came with these changes. */
const cameIn = (records: MutationRecord[]) => new Set(records.flatMap((r) => [...r.addedNodes]).filter((n): n is HTMLElement => n instanceof HTMLElement && n.isConnected))
const heights = (rows: Set<HTMLElement>) => [...rows].filter((row) => ![...rows].some((other) => other !== row && other.contains(row))).reduce((all, row) => all + row.offsetHeight, 0)

/** The first words in it, also in one that is on the page no more. */
const firstWords = (box: Element) => {
  const texts = document.createTreeWalker(box, NodeFilter.SHOW_TEXT)
  while (texts.nextNode()) if (/\S/.test(texts.currentNode.nodeValue!)) return texts.currentNode as Text
}
/** A page can draw all of its rows another way at another width (Settings, on a phone on its side), as other boxes: each is the one that
 *  begins with the same words now, where only one does. */
const drawnAnew = (el: Element, marks: Mark[]) => {
  const said = new Map<string, Text | null>(), texts = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
  while (texts.nextNode()) {
    const text = texts.currentNode as Text, words = text.data.trim()
    if (words) said.set(words, said.has(words) ? null : text)
  }
  return marks.map((mark) => {
    const was = firstWords(mark.row), now = was && said.get(was.data.trim())
    if (!now) return mark
    let row = now.parentElement!
    for (let box = was.parentElement!; box !== mark.row && row.parentElement !== el && firstWords(row.parentElement!) === now; box = box.parentElement!) row = row.parentElement!
    return { ...mark, row }
  })
}
/** So long after the width has changed that is looked for. */
const DRAWN_MS = 2000

/** On its way the anchors are looked for no more often than this. */
const LOOK_MS = 100
/** In a list longer than this the first row in view is looked for by halves, after the few that can be pinned over it. */
const LONG = 64, PINNED = 4
const firstBelow = (rows: HTMLCollection, from: number, edge: number) => {
  let low = from, high = rows.length - 1
  while (low < high) {
    const mid = (low + high) >> 1
    let at = mid
    while (at < high && !rows[at]!.getClientRects().length) at++
    // None of them has a place of its own.
    if (!rows[at]!.getClientRects().length) return low
    if (rows[at]!.getBoundingClientRect().bottom > edge + 1) high = mid
    else low = at + 1
  }
  return low
}

const px = (length: string) => parseFloat(length) || 0
const ROOM = 'room'
/** So much more room on one side of `box` than its page gives it (`whole`: all there is), as a layer of its own over that: an animation
 *  that stands still. Written in the page's own place it came only by and by where that is eased (the channel list's foot, once the
 *  keyboard has gone), was measured before it was there, and what the page gave there meanwhile counted for nothing. */
const layer = (box: HTMLElement, side: 'marginTop' | 'paddingBottom') => {
  let run: Animation | undefined, there = ''
  return (more: number, whole = false) => {
    const now = more ? `${whole} ${more}px` : ''
    if (now === there) return
    there = now
    run?.cancel()
    run = more ? box.animate({ [side]: [`${more}px`, `${more}px`] }, { id: ROOM, duration: 1, fill: 'both', composite: whole ? 'replace' : 'add' }) : undefined
    run?.finish()
  }
}
/** What is in it asks how tall it is within (@container): room at its foot would change that. */
const sized = (style: CSSStyleDeclaration) => /^size\b/.test(style.containerType)
/** Which box makes `el`, a line or a grid, longer by room at its foot: there its own can count for nothing (in WebKit; and where
 *  its part is only as tall as its view), and then it is the last one in it whose does. Not known before it is longer than its view. */
const footOf = (el: HTMLElement): HTMLElement | null | undefined => {
  if (!scrolls(el)) return undefined
  const long = el.scrollHeight
  for (let box: Element | undefined = el; box instanceof HTMLElement;) {
    if (!sized(getComputedStyle(box))) {
      const room = layer(box, 'paddingBottom')
      room(8)
      const counts = el.scrollHeight - long > 7
      room(0)
      if (counts) return box
    }
    box = [...box.children].findLast((part) => part.getClientRects().length > 0 && !/absolute|fixed/.test(getComputedStyle(part).position))
  }
  return null
}

/** Where the last part of a box ends, as laid out: what is drawn past that on its way, or stands apart from the rest, is not asked. */
const endOf = (box: Element) => {
  let part = box.lastElementChild
  while (part && (!part.getClientRects().length || /absolute|fixed|sticky/.test(getComputedStyle(part).position))) part = part.previousElementSibling
  return part instanceof HTMLElement ? part.offsetTop + part.offsetHeight : 0
}

function hold(el: HTMLElement): Holder {
  el.style.overflowAnchor = 'none'
  // `behind`: the row over the first of them, of which he sees only the end, and how much he sees over that first one.
  // `boxes`: where the boxes begin that these stand in. `clicked`: what he has just pressed, from the part under his pointer on, which the
  // click can draw anew, to all of it.
  let anchors: Mark[] = [], behind: Mark | undefined, sliver = 0, pressed: Mark | undefined, boxes = new Map<Element, number>()
  let clicked: Mark[] = [], clickedAt = 0
  const log = el.matches(LOG)
  // Where it has been put, until he scrolls it: a scroll to anywhere else is the reader's.
  let heldAt = 0
  // As last seen, and when: where it stands, how tall its view is, how much more there is below that, and whether he has gone down it.
  let at = 0, high = 0, below = 0, seen = 0, down = false
  // Where it stood in the last picture, and how far it went for that on its way.
  let shown = 0, step = 0
  // So far, less than a pixel, what he sees still stands off where it is to be. Forgotten, a line that folds above him in many small
  // steps took him along.
  let rest = 0
  // The anchors of where he last went himself, and those its page has drawn in their place since. Whether the width has changed since,
  // and when. How far down he was until then, as a share of it all.
  let homes: Mark[] = [], drawn: Mark[] = [], wide = el.clientWidth, turned = false, turnedAt = 0, far = 0
  // Its page's own room, over its rows and under them (as last seen, with its place), and what is kept there besides.
  let base: HTMLElement | null | undefined, line = false, head = 0, own = 0, room = 0, foot: ReturnType<typeof layer> = () => {}
  const owns = () => (base ? px(getComputedStyle(base).paddingBottom) - room : 0)
  const pads = () => {
    const style = getComputedStyle(el), was = line
    line = (/flex|grid/.test(style.display) && !/^column/.test(style.flexDirection)) || sized(style)
    if (line !== was || !base?.isConnected) {
      foot(room = 0)
      base = line ? footOf(el) : el
      foot = base ? layer(base, 'paddingBottom') : () => {}
      own = owns()
    }
    head = px(style.paddingTop)
  }
  // The room it has from now on. False, and none: something in it takes its size from what that leaves. It gets smaller with it, and
  // more would be asked for. (That shows against what it is with none at all; asked on its way, that would end it.)
  const gives = (more: number) => {
    if (!base) return true
    const read = endOf(base), bare = more && more !== room && !moving
    if (bare) foot(0)
    const end = bare ? endOf(base) : read
    foot(room = more)
    if (Math.max(Math.abs(read - end), Math.abs(endOf(base) - end)) <= 1) return true
    foot(room = 0)
    return false
  }
  // It goes as he scrolls away from it: where the list rests there is as much as holds it there, and at its top none. (Not on its
  // way: gone all at once, or then, an iPhone draws what is past the new end closer, under his finger.)
  const leaves = () => {
    const needs = at > GIVE ? Math.max(0, Math.ceil(-below)) : 0
    if (needs < room) foot(room = needs)
  }
  const presses = () => {
    if (performance.now() - clickedAt > WAKE_MS) clicked = []
    if (!pressed && !clicked.length) return
    const place = placeIn(el), put = (row: Element) => { boxes.set(row, place(row) - rest); return boxes.get(row)! }
    if (pressed) {
      pressed.top = put(pressed.row)
      for (let box = pressed.row.parentElement; box && box !== el; box = box.parentElement) put(box)
    }
    for (const one of clicked) one.top = put(one.row)
  }
  const mark = (row: Element, top: number): Mark => {
    const over: Element[] = []
    for (let part = row; part !== el; part = part.parentElement!) if (part.previousElementSibling) over.push(part.previousElementSibling)
    return { row, top, over }
  }
  // The anchors: walking down from the list, a box wholly above the view is passed over, one that
  // starts in view is an anchor, and one that straddles the top edge is opened (what changes inside
  // a section that began above the view does not move the section's own top). A pinned box (sticky
  // pills, a sticky header) never moves with the list and is never one, and what it lies over is
  // not in view. Nor is what stands in a box as tall as the others make it (contain: size, the picture
  // beside a form): in its middle it goes by half of what they do. Cheap: only the boxes along the top
  // edge are read.
  const remember = (his = false) => {
    // Another width is heard of first: what stands here now is not where he went.
    if (el.clientWidth !== wide) return changed()
    if (his) rest = 0
    seen = performance.now()
    at = shown = el.scrollTop
    high = el.clientHeight
    down = goneDown(el)
    if (down && (base ? !base.isConnected : base === undefined)) pads()
    own = owns()
    below = el.scrollHeight - room - high - at
    const view = el.getBoundingClientRect().top, place = placeIn(el)
    let edge = view, spanning: Mark | undefined
    anchors = []
    boxes = new Map()
    const walk = (parent: Element) => {
      const rows = parent.children
      for (let i = 0; i < rows.length && anchors.length < 3; i++) {
        if (i === PINNED && rows.length > LONG) i = firstBelow(rows, i, edge)
        const row = rows[i]!, box = row.getBoundingClientRect(), top = box.top - glidesBy(row)
        // A box that is only its rows (a group of threads) has no place of its own: they stand in the list themselves.
        if (!box.height && getComputedStyle(row).display === 'contents') walk(row)
        if (!box.height || top + box.height <= edge + 1) continue
        const { position, contain } = getComputedStyle(row)
        if (position === 'sticky' || position === 'fixed') {
          if (position === 'sticky' && box.top <= edge + 1 && box.bottom < view + high / 2) edge = box.bottom
          continue
        }
        if (top >= edge - 1) anchors.push(mark(row, place(row) - rest))
        else {
          const filled = /(^| )(size|strict)/.test(contain), begun = mark(row, place(row) - rest)
          boxes.set(row, begun.top)
          if (!filled || !spanning) spanning = begun
          if (!filled && !scrollsItself(row) && row.localName !== 'svg') walk(row)
        }
      }
    }
    walk(el)
    if (!anchors.length && spanning) anchors = [spanning]
    behind = spanning && !spanning.row.contains(anchors[0]!.row) ? spanning : undefined
    sliver = behind ? anchors[0]!.top + rest + view - edge : 0
    if (his) {
      homes = down ? anchors : []
      drawn = []
      turned = false
    }
    if (!turned) far = at / Math.max(1, at + high + below)
    presses()
    // Until he scrolls it, it is what holds it where it was put.
    if (!moving && heldAt < 0) leaves()
  }

  // What folds in it goes its next step with the picture, before the list's scroll is heard, and is told of after that. Looked at anew
  // in between, that step would count as where he went, and half of a fold above him took him along: so that is made up for first. (What
  // he has pressed can stand under a fold, and the first row over it.)
  const caughtUp = () => {
    const place = placeIn(el), now = el.scrollTop
    if ([pressed, clicked.find(isThere), anchors.find(isThere)].some((mark) => mark && Math.abs(place(mark.row) + now - mark.top - at - rest) >= 0.05)) changed()
  }
  const look = (his: boolean) => {
    caughtUp()
    remember(his)
  }

  // On its way: his finger, a wheel, a glide. That is over after a moment's silence only if it has then not moved over two
  // frames either, and no finger is on it: a page that stands still hears of no scroll (follow.ts). Next to nothing is done
  // meanwhile: a phone has its hands full with the rows that come into view.
  let moving = false, byHand = false, awaited = false, last = -MOMENT, late = 0
  const waiting = new Set<() => void>()
  const rests = (ms = MOMENT) => {
    awaited = true
    window.setTimeout(() => {
      const more = last + MOMENT - performance.now(), was = el.scrollTop
      if (more > 0) return rests(more)
      requestAnimationFrame(() => requestAnimationFrame(() => {
        if (under.has(el) || el.scrollTop !== was) return rests()
        caughtUp()
        moving = awaited = false
        stands()
      }))
    }, ms)
  }
  const setsOff = () => {
    moving = true
    last = performance.now()
    if (!awaited) rests()
  }
  // Until then a place written by script would end an iPhone's glide there and then. What came or went above is taken up by
  // the first box in it, and becomes its place once it stands.
  let first: HTMLElement | undefined, lifted = 0, lifts: ReturnType<typeof layer> = () => {}
  const lift = (by: number) => {
    if (Math.abs(by) < 1) return
    const top = [...el.children].find((box): box is HTMLElement => box instanceof HTMLElement && box.getClientRects().length > 0 && !/absolute|fixed/.test(getComputedStyle(box).position))
    if (!top) return
    if (top !== first) {
      // Something has come in over the one that had it: that would be drawn over what he sees.
      lifts(0)
      if (!first?.isConnected) lifted = 0
      first = top
      lifts = layer(top, 'marginTop')
    }
    lifted += by
    lifts(-lifted)
  }
  const stands = () => {
    step = 0
    remember(!turned)
    byHand = false
    if (first) {
      lifts(0)
      first = undefined
      changed([], true)
      placed(el)
    }
    watch()
    for (const run of [...waiting]) { waiting.delete(run); run() }
  }

  // By so much in this step, for those who draw what changed on its way (card-grows.ts), whoever of us hears of it first. And the row
  // that told it, with where the boxes it stands in began before that: of what changes in one of them only what is over that row counts.
  let took = 0, teller: Mark | undefined, began = boxes
  const takes = (by: number, tells: Mark | undefined) => {
    if (!by || !tells) return
    if (!teller) {
      queueMicrotask(() => { took = 0; teller = undefined })
      teller = tells
      began = boxes
    }
    took += by
  }
  // `all`: also of a list that stands at its very top, where what comes in first pushes the rest down. `again`: something in it takes
  // its size from the ample room, so it is read without that (1); or from the room it needs too, so it has none (2).
  const changed = (records: MutationRecord[] = [], all = false, again = 0) => {
    const free = travelling.has(el) || (log && below < LOG_END), before = took, pressing = performance.now() - clickedAt < WAKE_MS
    // Where a row's look hangs on its list's width (@container) WebKit lays the list out once with the rows that went gone and
    // those that came not there yet, and fits its place to that: a row that went as another came in had the list slip by it, and
    // that looked like his own scroll. With ample room at the foot nothing is fitted, and what moved since is somebody's scroll.
    // It comes before anything is asked of the page: with the first question all is laid out, and the place fitted. (Not where the end is
    // farther off than what is in view, unless he has just pressed something: "Show fewer" can leave less than that.)
    // (Always less than its view, which is told in whole pixels: a box is at least as tall as its padding, and would stand elsewhere.)
    const ends = at + below, was = room, most = (tall: number) => Math.max(0, Math.floor(tall - 1 - head - own))
    const ample = !free && !again && base && down && (pressing || ends - shown < high) ? Math.max(0, most(high) - room) : 0
    if (ample) foot(own + room + ample, true)
    const now = el.scrollTop, tall = el.clientHeight
    // Not drawn at the moment, it has no place.
    if (!tall) return foot(room)
    if (free) {
      wide = el.clientWidth
      remember()
      stoodAt.set(el, at)
      return changedIn(el)
    }
    // How long the list is without that room. (A row on its way up, drawn past the end, is drawn within it.)
    const long = el.scrollHeight - ample - room, end = long + room - tall
    // Laid out before this was heard, it has been fitted already: to its end, or to what that was without the rows that came. (A list in a
    // container of its page is laid out so in WebKit before the ample room is there.) With more gone than that is, to the end of that room.
    // At 0 the page has sent it there itself. With all of it in view an iPhone's and an iPad's list stands at its unseen pixel instead
    // (styles/69-gives.css); a computer's has none, and nothing tells the two from each other.
    const came = heights(cameIn(records))
    const fitted = now < shown && (now > GIVE ? [end, end + ample].some((e) => Math.abs(e - now) < 2 || Math.abs(e - came - now) < 24) : now > 0 && end - came <= GIVE)
    const across = el.clientWidth !== wide
    if (across) {
      turned = true
      turnedAt = performance.now()
    }
    const there = (marks: Mark[]) => marks.filter(isThere), held = pressed && isThere(pressed)
    if (homes.length && !there(homes).length) {
      if (!turned) homes = []
      // Always by those he saw: a row for the other width is a box of another kind.
      else if (!there(drawn).length && performance.now() - turnedAt < DRAWN_MS) drawn = drawnAnew(el, homes)
    }
    // All of them such signs of one row: that row, then.
    const inRow = () => {
      for (let box = anchors[0]?.row.isConnected ? anchors[0].row.parentElement : null; box && box !== el; box = box.parentElement) {
        const top = boxes.get(box)
        if (top !== undefined && isThere({ row: box, top, over: [] })) return [{ row: box, top, over: [] }]
      }
      return []
    }
    const place = placeIn(el), from = (a: Mark) => place(a.row) - a.top
    const control = clicked.at(-1)
    if (control && !isThere(control)) {
      const row = drawnAgain(control, records)
      clicked = row ? [{ ...control, row }] : []
    }
    const click = !held && !moving && !across && pressing ? clicked.find(isThere) : undefined
    // (Also by less than a pixel: a fold sets off by such steps.)
    const wake = click && from(click) + now - at <= -0.05 && inOrder(click, 0, [click])
    if (wake) clickedAt = performance.now()
    // What he sees now; and, once the width has changed, what he saw where he last went himself.
    const sees = held ? [pressed!] : wake ? [click] : !down && !all ? [] : there(anchors).length ? there(anchors) : inRow(), went = turned && !moving && !held ? there(there(homes).length ? homes : drawn) : []
    const middle = (marks: Mark[]) => marks.map(from).sort((a, b) => a - b)[(marks.length - 1) >> 1]!
    // Told by the first that went nowhere on its own (on his way they are of a moment ago: by the first whose top he still sees). Where
    // each of them has passed another, by the one that went least.
    const told = sees.filter(inOrder), least = () => sees.reduce((a, b) => (Math.abs(from(b) + now - at) < Math.abs(from(a) + now - at) ? b : a))
    const next = told.find((a) => a.top + at - now >= -1) ?? told.at(-1) ?? (sees.length ? least() : undefined)
    // The first of them has gone from there: the gap closes from above or from below, wherever he sees less. (Of tall rows in a low view
    // the next one stands out of his sight, and took along all he saw.)
    const gone = !held && !wake && (down || all) && told[0] !== anchors[0] && behind && isThere(behind) && sliver + at - now > (next ? tall - (next.top + at - now) : 0)
    const tells = gone ? behind : next
    // By so much what is above him got longer, and by so much of it just now. Its page has made up for that by a place of its own
    // where it has gone as far since the last picture (on its way about as far, without his own way: at most as far as for the
    // picture before).
    const grown = () => (tells ? from(tells) + now - at : 0), by = grown(), just = by - rest
    const since = now - shown, his = moving ? Math.min(Math.max(since, Math.min(step, 0)), Math.max(step, 0)) : 0
    const made = !fitted && !across && Math.abs(just) >= 1 && Math.abs(just - since + his) <= Math.min(Math.abs(just) / 2, moving ? Infinity : 1)
    stoodAt.set(el, fitted ? shown : made ? now - by : now)
    const stood = now === at || fitted
    // He has begun to scroll it in this very picture: that is heard of after this.
    if (!moving && !stood && !made && !across && inHand(el)) setsOff()
    let to = now
    if (made) takes(by, tells)
    // Once more where a margin of its own took some of it.
    else if (moving && !fitted) for (let i = 0; i < 2; i++) { const more = grown(); lift(more); takes(more, tells) }
    else if (tells && (stood || (across && went.length))) {
      // What it has been fitted by went above too. (On its way: to where it stood in the last picture, which that has ended.) No further up
      // than its top.
      if (!across && Math.abs(by) >= 1) takes(Math.max(by, -at), tells)
      const off = from(tells) + shown - at
      if (Math.abs(off) >= 1) to = Math.max(0, now + off)
    }
    // Pulled past its end it is held at that end: there it springs back to.
    if (moving) to = Math.min(to, ends + was + (fitted ? by : 0))
    // The room that keeps a view scrolled to there where it is: what of it would lie past the list's end. (Not where the view got
    // taller, as the keyboard goes or the phone is turned: the list's end is at its foot then. Nor with nothing left of what he
    // saw: that is another page. Nor where he sees nothing of it.)
    const rows = first ? el.scrollHeight - ample - was : long, keeps = base && again < 2 && !across && tall <= high && tells && (moving || stood) && !isAway(el)
    // Back to where he last went himself only as far as the list goes: room is for what he sees, never for a way.
    if (went.length && !made && (stood || across)) to = Math.max(0, Math.min(now + middle(went), Math.max(rows - tall, keeps ? to : 0)))
    // Drawn anew for that width, and by no words to be told from each other: he stays as far down in them as he was.
    else if (turned && !moving && !tells && stood && homes.length && anchors.length && !there(anchors).length) to = Math.max(0, Math.min(Math.round(far * rows), rows - tall))
    const needs = keeps && to > GIVE && to < rows ? Math.max(0, Math.min(Math.ceil(to + tall - rows), most(tall))) : 0
    if (!gives(needs)) {
      took = before
      return changed(records, all, again + 1)
    }
    // Its page has a shorter foot than when he was seen last (the keyboard went, a bar): nobody is told of that. At its end he goes
    // down with it. Where he stood above that end already, what he sees stays.
    const less = keeps && to > GIVE ? own - owns() : 0, lacks = less >= 1 ? Math.ceil(to - Math.max(0, at + less - ends) + tall - el.scrollHeight) : 0
    if (lacks > 0) gives(Math.min(room + lacks, most(tall)))
    if (!moving || fitted) {
      if (to !== el.scrollTop) el.scrollTop = to
      // WebKit takes whole px only, and leaves off what is over them: 0.99 of one is seen.
      if (to - el.scrollTop > 0.5) el.scrollTop = Math.ceil(to)
      heldAt = el.scrollTop
    } else if (room) heldAt = to
    // Read last: a scrollbar that takes room beside the rows can have gone with the ample one.
    wide = el.clientWidth
    rest = tells ? from(tells) + (moving && !fitted ? now : shown) - at : 0
    if (Math.abs(rest) >= 1) rest = 0
    remember()
    changedIn(el)
  }
  const sizes = new ResizeObserver(() => {
    if (!room) pads()
    // At another width its page can give it another foot. Else that is the page's own way, which what he sees goes with at the end.
    if (el.clientWidth !== wide) own = owns()
    changed()
  })
  // By its outer edge: the room at its foot is no other size.
  sizes.observe(el, { box: 'border-box' })
  // Its rows once it has been scrolled and stands: there can be thousands.
  let watched = false
  const watch = () => {
    if (!watched) for (const child of el.children) sizes.observe(child)
    watched = true
  }
  shape!.observe(el, { childList: true, subtree: true, characterData: true })
  putRight.set(el, (sized) => {
    tell(shape!.takeRecords())
    if (sized) changed()
  })
  changedAbove.set(el, (box, by) => {
    tell(shape!.takeRecords())
    if (!teller || Math.abs(took) < 1) return 0
    const place = placeIn(el), top = place(teller.row), begins = place(box), was = began.get(box)
    if (box.contains(teller.row)) return was === undefined ? 0 : top - begins - (teller.top - was)
    return precedes(box, teller.row) && begins + box.offsetHeight <= top + 1 ? by : 0
  })
  pads()
  remember()
  changedIn(el)

  return {
    heard(records) {
      for (const r of records) if (r.target === el) {
        for (const node of r.removedNodes) if (node instanceof Element) sizes.unobserve(node)
        if (watched) for (const node of r.addedNodes) if (node instanceof Element && node.parentElement === el) sizes.observe(node)
      }
      changed(records)
    },
    scrolled() {
      const now = performance.now(), top = el.scrollTop, his = top !== heldAt
      // Only fitted: to another width, or to rows that end higher up (a fold in them begins). That is still to be heard of.
      const shorter = () => top < at && el.scrollHeight - el.clientHeight - top < 2 && el.scrollHeight - owns() < at + high + below + room - own - 0.5
      if (!moving && (el.clientWidth !== wide || shorter())) return changed()
      if (top !== shown) step = top - shown
      shown = top
      // Its own writing is heard too. One that goes on is on its way, whoever sent it.
      if (his) {
        heldAt = -1
        clicked = []
        if (under.has(el)) byHand = true
        if (byHand || now - last < MOMENT) moving = true
        last = now
        if (!awaited) rests()
      }
      // Nothing in it changes its place by that, and what does is told from where it was seen last.
      if (!moving || now - seen >= LOOK_MS) return look(his)
      // Where it has stopped is looked at too, for a phone that is turned before it has come to rest.
      late ||= window.setTimeout(() => {
        late = 0
        if (seen < last) look(true)
      }, LOOK_MS)
    },
    press(row) {
      pressed = row && !pinned(row, el) ? { row, top: 0, over: [] } : undefined
      presses()
    },
    clicked(part) {
      clicked = []
      clickedAt = performance.now()
      const all = part.closest(CONTROL) ?? part
      if (!pinned(part, el)) for (let at = part; at !== el; at = at.parentElement!) {
        clicked.push(mark(at, 0))
        if (at === all) break
      }
      presses()
    },
    inHand: () => inHand(el) || (moving && byHand),
    goes(by) {
      el.scrollTop += by
      heldAt = el.scrollTop
      remember()
    },
    again() {
      clicked = []
      lifts(0)
      first = undefined
      foot(room = 0)
      byHand = false
      wide = el.clientWidth
      remember(true)
    },
    atRest: (run) => { if (moving) waiting.add(run); else run() },
  }
}

if (typeof document !== 'undefined') {
  const on = { capture: true, passive: true }
  listen(document, 'scroll', ({ target: el }) => { if (el instanceof HTMLElement && (holders.has(el) || (!hasOwn(el) && goneDown(el)))) holderOf(el)?.scrolled() }, on)
  listen(document, 'touchstart', (e) => {
    if (e.touches.length !== 1) return
    under = new Set(e.composedPath())
    followTouch(e, { end: () => { under = new Set() } })
  }, on)
  listen(document, 'wheel', (e) => { rolled = e.target instanceof Node ? new WeakRef(e.target) : undefined; rolledAt = performance.now() }, on)
  // The boxes that hold what was pressed, each with what of that stands in it. No part of a sign: an arrow turns as it folds something,
  // and what is seen of it stands elsewhere then.
  const pressedIn = (e: Event, tell: (holder: Holder, row: Element) => void) => {
    const path = e.composedPath().filter((box) => box instanceof HTMLElement)
    let row = path[0]
    if (!row || row.closest(CHAT)) return
    for (const box of path) {
      const holder = holderOf(box)
      if (!holder) continue
      if (box !== row) tell(holder, row)
      row = box
    }
  }
  // Before the click is heard by anybody else: what it changes is told from here.
  document.addEventListener('click', (e) => pressedIn(e, (holder, row) => holder.clicked(row)), on)
  // What he presses stays under his finger, also where there is nothing to scroll yet: until he draws it off, or the click has
  // found it.
  let letGo = () => {}
  document.addEventListener('pointerdown', (e) => {
    letGo()
    const boxes: Holder[] = []
    pressedIn(e, (holder, row) => { holder.press(row); boxes.push(holder) })
    if (!boxes.length) return
    const heard = new AbortController(), until = { capture: true, signal: heard.signal }
    let timer = 0
    letGo = () => {
      heard.abort()
      window.clearTimeout(timer)
      for (const box of boxes) box.press(null)
    }
    listen(window, 'pointermove', (m) => { if (Math.hypot(m.clientX - e.clientX, m.clientY - e.clientY) > SLOP) letGo() }, until)
    window.addEventListener('pointerup', () => { timer = window.setTimeout(letGo, CLICK_MS) }, until)
    for (const kind of ['pointercancel', 'dragstart', 'click']) window.addEventListener(kind, letGo, until)
    window.addEventListener('blur', letGo, { signal: heard.signal })
  }, on)
}

/** Runs `run` now, or once the list has come to rest after his hand moved it: what waits to be drawn in it. */
export const whenListRests = (list: HTMLElement, run: () => void) => {
  const holder = holders.get(scrollerOf(list))
  if (holder) holder.atRest(run)
  else run()
}

/** What a press makes in a page is seen whole as it comes, and as another comes in its place. `of`: which one stands there now, none for
 *  nothing. What is there as its page opens is not of his making: that stays as it opens. */
export function useSeenWhole(made: RefObject<HTMLElement | null>, of: unknown) {
  const was = useRef(of)
  useLayoutEffect(() => {
    if (of && of !== was.current && made.current) showWhole(made.current)
    was.current = of
  }, [of])
}

/** Another list stands in it now, where it is to stand: nothing is held in it of where the one before stood. */
export const otherList = (scroller: HTMLElement) => holders.get(scroller)?.again()
/** With another `of` it is another list (a server's, what a word finds). */
export function useOtherList(scroller: RefObject<HTMLElement | null>, of: string) {
  useLayoutEffect(() => { if (scroller.current) otherList(scroller.current) }, [of])
}
