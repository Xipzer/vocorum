// What a press opens in a chat (an agent's steps, a thought's words, a transcript) comes out from under its line, and
// goes back under it. The list has its new height at once, so its place is kept as for any other change; only then does
// what he sees go from where it was to where it is, by transform: what stands above the opened part with its line, what
// stands below it by itself, and the opened part between the two. In a card (.fold-frame around the line and what it
// opens) the outline goes with them.
import type { MouseEvent as ReactMouseEvent } from 'react'
import { flushSync } from 'react-dom'
import { motionAt } from './motion.ts'
import { fits } from './window-fits.ts'

type Way = { up: Element[]; down: Element[] }
/** Placed against a frame further up (the face, the toolbar, a thread's spine), not in line with what stands beside it. */
const placed = (e: Element) => getComputedStyle(e).position === 'absolute'
// What is moved by transform becomes the frame of all that is placed in it: the face, whose frame is its row, jumped into
// the words for as long as its line moved. So a piece goes as one only if all that is placed in it has its frame in it too.
const holds = (e: Element) => getComputedStyle(e).position !== 'static' || [...e.querySelectorAll<HTMLElement>('*')].every((c) => !c.offsetParent || e.contains(c.offsetParent) || !placed(c))
export const whole = (e: Element): Element[] => holds(e) ? [e] : [...e.children].flatMap(whole)
// Everything he sees on each side of `head`, as few and as large pieces as there are: its neighbours, its row's, the row's own.
function around(head: Element, pane: Element, far: number, itself = true): Way {
  const own = head.nextElementSibling?.matches('.unfolds') ? head.nextElementSibling : null, row = head.closest('.message')
  const view = pane.getBoundingClientRect(), up: Element[] = [], down: Element[] = []
  let at: Element = head
  if (itself) up.push(...whole(head))
  while (at !== pane) {
    // The rows stand in their order. In a row the last to come can stand at its top (the toolbar), and is asked for past what is out of view.
    const within = row?.contains(at) && at !== row
    for (let e = at.previousElementSibling; e; e = e.previousElementSibling) {
      if (e.getBoundingClientRect().bottom < view.top - far) { if (within) continue; break }
      up.push(...whole(e))
    }
    for (let e = at.nextElementSibling; e; e = e.nextElementSibling) {
      if (e === own) continue
      if (e.getBoundingClientRect().top > view.bottom + far) { if (within) continue; break }
      down.push(...whole(e))
    }
    if (!at.parentElement) break
    at = at.parentElement
  }
  return { up, down }
}
// A closed <details> has its fold too, not shown.
const foldAfter = (head: Element) => head.nextElementSibling?.matches('.unfolds') && !head.matches('details:not([open]) > summary') ? (head.nextElementSibling as HTMLElement) : null
const topOf = (el: Element) => el.getBoundingClientRect().top

// While it moves, the rows are drawn where they are not: the list measures none of them (unfolding), it is told at the
// end. `still`: not on a glide or a jump of its own. `placed`: its content has just changed height under his press;
// `up`: he reads from that far further up, also from where he is (0), and is not kept at the end.
// `rests`: all of it is over; at the end again it follows the end again.
type List = { still: () => boolean; placed: (up?: number) => void; settled: () => void; rests: () => void }
const lists = new WeakMap<Element, List>()
export function foldsIn(pane: HTMLElement, list: List) {
  lists.set(pane, list)
  return () => {
    running.get(pane)?.()
    lists.delete(pane)
    const first = pane.firstElementChild as HTMLElement | null
    if (first) first.style.marginTop = ''
  }
}
const running = new WeakMap<Element, () => void>()
export const unfolding = (pane: Element) => running.has(pane)
/** Everything stands where it is from now on: something is about to measure the rows. */
export const unfolded = (pane: Element) => running.get(pane)?.()

// At the end of a chat what opens pushes everything over it up, and its line from under his finger. Here the line stays: the
// list goes back by as much, and where there is nothing to go back to (all of it was in view), the room there was over the
// first row is kept.
function stays(pane: HTMLElement, list: List, head: Element, stood: number) {
  const first = pane.firstElementChild as HTMLElement
  first.style.marginTop = ''
  list.placed()
  const up = stood - topOf(head), room = Math.max(0, up - pane.scrollTop)
  if (up < 1) return
  if (room) first.style.marginTop = `${parseFloat(getComputedStyle(first).marginTop) + room}px`
  list.placed(up - room)
}

/** Makes `change`, which opens or closes the `.unfolds` right after `head`, and shows the way there. `stay`: its line stays under
 *  his finger, also at the end of the chat. */
export function unfold(head: HTMLElement, change: () => void, stay = false) {
  const pane = head.closest<HTMLElement>('.chat-history'), list = pane && lists.get(pane)
  const { ms, ease } = motionAt(head, '--move', '--ease-out')
  if (!pane || !list) return change()
  if (!list.still() || !ms || document.hidden) {
    // Without the way too it is his press: what stood below the line is not held where it was.
    const stood = topOf(head)
    flushSync(change)
    if (!stay) return list.placed()
    stays(pane, list, head, stood)
    return list.rests()
  }
  // Where all of it is seen now, also half way through an earlier press.
  const was = foldAfter(head), wasIn = was?.firstElementChild
  const box = head.matches('summary') ? head.parentElement! : head
  const frame = box.parentElement?.matches('.fold-frame') ? box.parentElement : null, framed = frame?.getBoundingClientRect()
  const from = around(head, pane, 0), before = new Map<Element, DOMRect>(), stood = topOf(head)
  for (const e of [...from.up, ...from.down]) before.set(e, e.getBoundingClientRect())
  const old = was && wasIn && { end: was.getBoundingClientRect().bottom, top: topOf(wasIn), width: was.offsetWidth, copy: was.cloneNode(true) as HTMLElement }
  const scrolled = was ? [...was.querySelectorAll('.step-text')].map((e) => e.scrollTop) : []
  running.get(pane)?.()
  flushSync(change)
  if (stay) stays(pane, list, head, stood)
  else list.placed()
  const now = foldAfter(head)
  // Something else than its own fold came or went (the messages themselves, while some are picked).
  if (Boolean(now) === Boolean(was)) return
  const size = (now ?? was)!, timing = { duration: ms, easing: ease, fill: 'backwards' as const }, { runs, go, off, between } = moves(before, timing)
  const a = stood - topOf(head), b = off(from.down) ?? a + (now ? -size.offsetHeight : old ? old.end - old.top : 0)
  const to = around(head, pane, Math.max(Math.abs(a), Math.abs(b)))
  // A card with more room round its words when it is open: what stands above it goes with its edge, not with the line in it.
  const edge = frame && framed ? framed.top - topOf(frame) : a
  go(to.up.filter((e) => !frame?.contains(e)), edge)
  go(to.up.filter((e) => frame?.contains(e)), a)
  go(to.down, b)
  // The card they stand in goes along: its outline, drawn by ::after, and the bar at its edge, by ::before, from where it
  // stood to where it stands.
  if (frame && framed) for (const pseudoElement of ['::after', '::before']) {
    const drawn = getComputedStyle(frame, pseudoElement)
    if (drawn.content === 'none') continue
    const at = frame.getBoundingClientRect(), out = parseFloat(drawn.top) || 0
    runs.push(frame.animate([{ top: `${framed.top - at.top + out}px`, bottom: `${at.bottom - framed.bottom + out}px` }, { top: `${out}px`, bottom: `${out}px` }], { ...timing, pseudoElement }))
  }
  let ghost: HTMLElement | undefined
  if (now) {
    between(now, a, b)
    lit(head, a, b, timing, runs)
  } else if (old) {
    ghost = pictured(old.copy, old.width)
    box.after(ghost)
    ;[...ghost.querySelectorAll('.step-text')].forEach((e, i) => { e.scrollTop = scrolled[i] ?? 0 })
    between(ghost, a, b, old)
  }
  until(pane, runs, () => {
    if (now) delete now.dataset['moving']
    ghost?.remove()
  }, stay ? list.rests : undefined)
}

/** A press on the summary of the browser's own fold: it opens and closes with the chat's motion. */
export const foldTheirs = (e: ReactMouseEvent<HTMLElement>) => {
  e.preventDefault()
  const details = e.currentTarget.parentElement as HTMLDetailsElement
  unfold(e.currentTarget, () => { details.open = !details.open })
}

/** A click on a line that folds something: under a finger its words open it, as a line of steps does, not only the small
 *  button in it. What opens something of its own among them keeps its press, and once a message stands open in its line the
 *  words are for reading. No layer over the words: a hold on them is still the message's. */
export function byWords(e: ReactMouseEvent<HTMLElement>) {
  const own = e.currentTarget.querySelector<HTMLElement>(':scope > button[aria-expanded="false"], :scope > .step-toggle')
  if (!own || !fits('(pointer: coarse)') || (e.target as Element).closest('a, button, [role=button], .spoiler, .hidden-value')) return
  e.stopPropagation()
  own.click()
}

/** Makes `change`, which gives `words`, there before and after, another height, and shows the way there: what it gains comes
 *  out from under it, what it loses goes back. Read from `from` px below its top: at the end of a chat, taller than there
 *  is room for, it begins at the top of the view, and what is below it is further down. `foot`: pressed at its foot, which
 *  stays. All that is drawn of it is of the parts in it: it has no ground of its own. */
export function refold(words: HTMLElement, change: () => void, from: number | 'foot' = 0) {
  const pane = words.closest<HTMLElement>('.chat-history'), list = pane && lists.get(pane)
  if (!pane || !list) return change()
  if (!list.still()) {
    flushSync(change)
    return list.placed()
  }
  const was = words.getBoundingClientRect(), before = new Map<Element, DOMRect>(), side = around(words, pane, 0, false)
  for (const e of [...side.up, ...side.down]) before.set(e, e.getBoundingClientRect())
  const old = { end: was.bottom, top: topOf(words.firstElementChild!) }, copy = words.cloneNode(true) as HTMLElement
  running.get(pane)?.()
  flushSync(change)
  list.placed()
  const more = words.offsetHeight - was.height
  const short = from === 'foot' ? was.bottom - words.getBoundingClientRect().bottom : more > 0 ? Math.min(was.top + from, pane.getBoundingClientRect().top + ROOM) - topOf(words) - from : 0
  if (short > 1) list.placed(short)
  const { ms, ease } = motionAt(words, '--move', '--ease-out')
  if (Math.abs(more) < 1 || !ms || document.hidden || framed(words)) return
  const now = words.getBoundingClientRect(), timing = { duration: ms, easing: ease, fill: 'backwards' as const }, { runs, go, off, between } = moves(before, timing)
  const a = off(side.up) ?? was.top - now.top, b = off(side.down) ?? was.bottom - now.bottom
  const to = around(words, pane, Math.max(Math.abs(a), Math.abs(b)), false)
  go(to.up, a)
  go(to.down, b)
  if (more > 0) {
    between(words, a, b)
    lit(words, a, b, timing, runs)
  } else {
    // Over what is left of it.
    words.after(pictured(copy, was.width))
    copy.style.translate = `${was.left - copy.getBoundingClientRect().left}px -100%`
    between(copy, a, b, old)
    runs.push(words.animate([{ opacity: 0 }, { opacity: 0 }], timing))
  }
  until(pane, runs, () => {
    if (more < 0) copy.remove()
    else delete words.dataset['moving']
  })
}
// How far under the view's top he begins to read.
const ROOM = 8
/** In a card, whose ground has its new height at once: what moves would be drawn over it. */
function framed(words: Element) {
  for (let e = words.parentElement; e && !e.matches('.message'); e = e.parentElement) {
    const { backgroundColor, borderTopWidth, overflowY } = getComputedStyle(e)
    if (!unseen(backgroundColor) || parseFloat(borderTopWidth) || overflowY !== 'visible') return true
  }
  return false
}
export const unseen = (colour: string) => /^(transparent|rgba\(.*, 0\))$/.test(colour)
/** All it was, for as long as it goes. */
function pictured(copy: HTMLElement, width: number) {
  copy.dataset['moving'] = copy.dataset['gone'] = ''
  copy.inert = true
  copy.setAttribute('aria-hidden', 'true')
  copy.style.width = `${width}px`
  for (const e of copy.querySelectorAll('[id]')) e.removeAttribute('id')
  return copy
}

function moves(before: Map<Element, DOMRect>, timing: KeyframeAnimationOptions) {
  const runs: Animation[] = []
  const move = (e: Element, y0: number, y1: number) => { if (Math.abs(y0) > 0.5 || Math.abs(y1) > 0.5) runs.push(e.animate([{ transform: `translateY(${y0}px)` }, { transform: `translateY(${y1}px)` }], timing)) }
  // What is placed goes from where it was itself: the toolbar hangs from its row's top, the spine from its top to its foot.
  const go = (side: Element[], by: number) => {
    for (const e of side) {
      const old = placed(e) && before.get(e), at = old && e.getBoundingClientRect()
      if (!old || !at) move(e, by, 0)
      else if (Math.abs(old.height - at.height) < 0.5) move(e, old.top - at.top, 0)
      else runs.push(e.animate([{ transform: `translateY(${old.top - at.top}px)`, height: `${old.height}px` }, { transform: 'none', height: `${at.height}px` }], timing))
    }
  }
  /** How far from its place the nearest of a side was seen. */
  const off = (side: Element[]) => { const e = side.find((e) => e.isConnected && !placed(e)); return e && before.get(e)!.top - topOf(e) }
  // `box` lies between them: what it says goes with what stands above, by `a`, and its foot, where it is cut, with what stands
  // below, by `b`; `old`: where both were seen, if it goes. For that all of it goes with its foot, and what is in it as far
  // against that. A clip-path would be drawn by the page, which on a busy phone is late, and he saw words over words.
  const between = (box: HTMLElement, a: number, b: number, old?: { top: number; end: number }) => {
    box.dataset['moving'] = ''
    const foot = old ? old.end - box.getBoundingClientRect().bottom : b, words = old ? old.top - topOf(box.firstElementChild!) : a
    move(box, foot, foot - b)
    for (const e of box.children) move(e, words - foot, words - a - (foot - b))
  }
  return { runs, go, off, between }
}
/** A row that is lit (the pointer is on it) is lit as far as it has come. */
function lit(within: Element, a: number, b: number, timing: KeyframeAnimationOptions, runs: Animation[]) {
  const row = within.closest<HTMLElement>('.message'), light = row && getComputedStyle(row).backgroundColor
  if (!row || !light || unseen(light)) return
  const far = (top: number, foot: number) => ({ background: `linear-gradient(${light}, ${light}) 0 ${top}px / 100% ${row.offsetHeight - top - foot}px no-repeat transparent` })
  runs.push(row.animate([far(Math.max(a, 0), Math.max(-b, 0)), far(0, 0)], timing))
}
function until(pane: HTMLElement, runs: Animation[], over: () => void, rests?: () => void) {
  const end = () => {
    if (running.get(pane) !== end) return
    running.delete(pane)
    for (const r of runs) r.cancel()
    over()
    lists.get(pane)?.settled()
    rests?.()
  }
  if (!runs.length) return (over(), rests?.())
  running.set(pane, end)
  void Promise.allSettled(runs.map((r) => r.finished)).then(end)
}
