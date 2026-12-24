// What a press opens in a chat (an agent's steps, a thought's words, a transcript) comes out from under its line, and
// goes back under it. The list has its new height at once, so its place is kept as for any other change; only then does
// what he sees go from where it was to where it is, by transform: what stands above the opened part with its line, what
// stands below it by itself, and the opened part between the two. In a card (.fold-frame around the line and what it
// opens) the outline goes with them.
import { flushSync } from 'react-dom'
import { motionAt } from './motion.ts'

type Way = { up: Element[]; down: Element[] }
/** Placed against a frame further up (the face, the toolbar, a thread's spine), not in line with what stands beside it. */
const placed = (e: Element) => getComputedStyle(e).position === 'absolute'
// What is moved by transform becomes the frame of all that is placed in it: the face, whose frame is its row, jumped into
// the words for as long as its line moved. So a piece goes as one only if all that is placed in it has its frame in it too.
const holds = (e: Element) => getComputedStyle(e).position !== 'static' || [...e.querySelectorAll<HTMLElement>('*')].every((c) => !c.offsetParent || e.contains(c.offsetParent) || !placed(c))
const whole = (e: Element): Element[] => holds(e) ? [e] : [...e.children].flatMap(whole)
// Everything he sees on each side of `head`, as few and as large pieces as there are: its neighbours, its row's, the row's own.
function around(head: Element, pane: Element, far: number): Way {
  const own = head.nextElementSibling?.matches('.unfolds') ? head.nextElementSibling : null
  const view = pane.getBoundingClientRect(), up: Element[] = [], down: Element[] = []
  let at: Element = head
  up.push(...whole(head))
  while (at !== pane) {
    for (let e = at.previousElementSibling; e; e = e.previousElementSibling) {
      if (e.getBoundingClientRect().bottom < view.top - far) break
      up.push(...whole(e))
    }
    for (let e = at.nextElementSibling; e; e = e.nextElementSibling) {
      if (e === own) continue
      if (e.getBoundingClientRect().top > view.bottom + far) break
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
// end. `still`: not on a glide or a jump of its own. `placed`: its content has just changed height under his press.
type List = { still: () => boolean; placed: () => void; settled: () => void }
const lists = new WeakMap<Element, List>()
export function foldsIn(pane: HTMLElement, list: List) {
  lists.set(pane, list)
  return () => {
    running.get(pane)?.()
    lists.delete(pane)
  }
}
const running = new WeakMap<Element, () => void>()
export const unfolding = (pane: Element) => running.has(pane)
/** Everything stands where it is from now on: something is about to measure the rows. */
export const unfolded = (pane: Element) => running.get(pane)?.()

/** Makes `change`, which opens or closes the `.unfolds` right after `head`, and shows the way there. */
export function unfold(head: HTMLElement, change: () => void) {
  const pane = head.closest<HTMLElement>('.chat-history'), list = pane && lists.get(pane)
  const { ms, ease } = motionAt(head, '--move', '--ease-out')
  if (!pane || !list?.still()) return change()
  if (!ms || document.hidden) {
    // Without the way too it is his press: what stood below the line is not held where it was.
    flushSync(change)
    return list.placed()
  }
  // Where all of it is seen now, also half way through an earlier press.
  const was = foldAfter(head), wasIn = was?.firstElementChild
  const frame = head.parentElement?.matches('.fold-frame') ? head.parentElement : null, framed = frame?.getBoundingClientRect()
  const from = around(head, pane, 0), before = new Map<Element, DOMRect>(), stood = topOf(head)
  for (const e of [...from.up, ...from.down]) before.set(e, e.getBoundingClientRect())
  const old = was && wasIn && { end: was.getBoundingClientRect().bottom, top: topOf(wasIn), width: was.offsetWidth, copy: was.cloneNode(true) as HTMLElement }
  const scrolled = was ? [...was.querySelectorAll('.step-text')].map((e) => e.scrollTop) : []
  running.get(pane)?.()
  flushSync(change)
  list.placed()
  const now = foldAfter(head)
  // Something else than its own fold came or went (the messages themselves, while some are picked).
  if (Boolean(now) === Boolean(was)) return
  const a = stood - topOf(head)
  const below = from.down.find((e) => e.isConnected && !placed(e))
  const size = (now ?? was)!
  const b = below ? before.get(below)!.top - topOf(below) : a + (now ? -size.offsetHeight : old ? old.end - old.top : 0)
  const timing = { duration: ms, easing: ease }, runs: Animation[] = []
  const move = (e: Element, y0: number, y1: number) => { if (Math.abs(y0 - y1) > 0.5) runs.push(e.animate([{ transform: `translateY(${y0}px)` }, { transform: `translateY(${y1}px)` }], timing)) }
  const to = around(head, pane, Math.max(Math.abs(a), Math.abs(b)))
  // What is placed goes from where it was itself: the toolbar hangs from its row's top, the spine from its top to its foot.
  const go = (side: Element[], by: number) => {
    for (const e of side) {
      const old = placed(e) && before.get(e), at = old && e.getBoundingClientRect()
      if (!old || !at) move(e, by, 0)
      else if (Math.abs(old.height - at.height) < 0.5) move(e, old.top - at.top, 0)
      else runs.push(e.animate([{ transform: `translateY(${old.top - at.top}px)`, height: `${old.height}px` }, { transform: 'none', height: `${at.height}px` }], timing))
    }
  }
  go(to.up, a)
  go(to.down, b)
  // The card they stand in goes along: its outline, drawn by ::after, from where it stood to where it stands.
  if (frame && framed) {
    const at = frame.getBoundingClientRect(), out = parseFloat(getComputedStyle(frame, '::after').top) || 0
    runs.push(frame.animate([{ top: `${framed.top - at.top + out}px`, bottom: `${at.bottom - framed.bottom + out}px` }, { top: `${out}px`, bottom: `${out}px` }], { ...timing, pseudoElement: '::after' }))
  }
  let ghost: HTMLElement | undefined
  if (now) {
    now.dataset['moving'] = ''
    move(now, b, 0)
    move(now.firstElementChild!, a - b, 0)
    // A row that is lit (the pointer is on it) is lit as far as it has come.
    const row = head.closest<HTMLElement>('.message'), light = row && getComputedStyle(row).backgroundColor
    if (row && light && !/^(transparent|rgba\(.*, 0\))$/.test(light)) {
      const lit = (top: number, foot: number) => ({ background: `linear-gradient(${light}, ${light}) 0 ${top}px / 100% ${row.offsetHeight - top - foot}px no-repeat transparent` })
      runs.push(row.animate([lit(Math.max(a, 0), Math.max(-b, 0)), lit(0, 0)], timing))
    }
  } else if (old) {
    ghost = old.copy
    ghost.dataset['moving'] = ghost.dataset['gone'] = ''
    ghost.inert = true
    ghost.setAttribute('aria-hidden', 'true')
    ghost.style.width = `${old.width}px`
    for (const e of ghost.querySelectorAll('[id]')) e.removeAttribute('id')
    const after = head.matches('summary') ? head.parentElement! : head
    after.after(ghost)
    const inner = ghost.firstElementChild!
    ;[...ghost.querySelectorAll('.step-text')].forEach((e, i) => { e.scrollTop = scrolled[i] ?? 0 })
    // Placed over where it stood: its foot goes with what stands below, its words with their line.
    const foot = old.end - ghost.getBoundingClientRect().bottom, words = old.top - topOf(inner)
    move(ghost, foot, foot - b)
    move(inner, words - foot, words - a - (foot - b))
  }
  const end = () => {
    if (running.get(pane) !== end) return
    running.delete(pane)
    for (const r of runs) r.cancel()
    if (now) delete now.dataset['moving']
    ghost?.remove()
    lists.get(pane)?.settled()
  }
  if (!runs.length) return ghost?.remove()
  running.set(pane, end)
  void Promise.allSettled(runs.map((r) => r.finished)).then(end)
}
