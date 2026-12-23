// How the line over the message box (FooterStatus in Chat.tsx) goes from one thing it says to the next (line-state.ts says
// when). A thing comes up from behind the box and goes down behind it again; the next comes as it goes. Its words may change
// while it stands: only another thing is a move.

import { useEffect, useLayoutEffect, useReducer, useRef, type ReactNode, type RefObject } from 'react'
import { isMark, nextLine, type LineState, type Now, type Says } from './line-state.ts'
import { motionAt, moved, reducedMotion } from './motion.ts'

/** What the line says now, and which thing on it that is: a run and the mark it ends in are one, two runs are two. */
export function useLineState(now: Now): { says: Says; thing: string | null } {
  const [, again] = useReducer((n: number) => n + 1, 0)
  const state = useRef<LineState & { run: number }>({ says: null, at: 0, run: 0 })
  const first = useRef(true)
  // A wait is over when its timer says so, also where the clock is a moment behind it.
  const over = useRef(0)
  const time = Math.max(performance.now(), over.current)
  const was = state.current, next = nextLine(was, { ...now, hidden: first.current || document.hidden }, time)
  first.current = false
  state.current = { ...next, run: was.run + (next.says === 'work' && was.says !== 'work' && was.says !== 'ending' ? 1 : 0) }
  const { says, at, wait } = next
  useEffect(() => {
    if (wait === undefined) return
    const timer = window.setTimeout(() => { over.current = time + wait + 1; again() }, wait)
    return () => window.clearTimeout(timer)
    // The wait is counted from `at`: drawn again in between, it is the same moment.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [says, at, wait === undefined, now.work])
  return { says, thing: says === 'work' || says === 'ending' || isMark(says) ? `run ${state.current.run}` : says }
}

const RISE_PX = 12, HOP_PX = 9, HOP_MS = 460
// The next thing comes when the one before is all but gone; a mark, which crosses all of its place, is gone.
const AFTER_OUT = 0.6

// Dots drawn anew go on where the ones before them were.
const inStep = (el: Element) => {
  for (const dot of el.querySelectorAll('.working-dots i')) for (const a of dot.getAnimations()) if (a.playState === 'running') a.startTime = 0
}

/** Moves the line's things as they change. The answer goes on the thing (LinePart). */
export function useLineMotion(slot: RefObject<HTMLElement | null>, thing: string | null, says: Says) {
  const part = useRef<HTMLSpanElement>(null)
  const last = useRef<{ thing: string | null; says: Says; el: HTMLElement | null; come?: Animation } | null>(null)
  useLayoutEffect(() => {
    const before = last.current, root = slot.current!, el = part.current
    last.current = { thing, says, el, ...(before?.thing === thing && before.come && { come: before.come }) }
    // What stands as the chat opens is there with it.
    if (before?.thing === thing || document.hidden || reducedMotion()) return
    if (el) inStep(el)
    if (!before) return
    const { ms: out, ease } = motionAt(root, '--fast', '--ease-out'), { ms: rise } = motionAt(root, '--move', '--ease-out')
    let after = 0
    // How far it had come when it was told to go: not at all, and there is nothing to take away.
    const shown = before.come && before.come.playState !== 'finished' ? before.come.effect!.getComputedTiming().progress ?? 0 : 1
    if (before.el && shown > 0) {
      const hops = isMark(before.says) && says !== 'work'
      goes(root, before.el, hops, shown, out)
      after = hops ? HOP_MS : out * AFTER_OUT
    }
    if (!el) return
    const undo = cut(el, root)
    const come = (el.firstElementChild as HTMLElement).animate([{ opacity: 0, transform: `translateY(${RISE_PX}px)` }, { opacity: 1, transform: 'none' }], { duration: rise, delay: after, easing: ease, fill: 'backwards' })
    come.onfinish = come.oncancel = undo
    last.current.come = come
  }, [slot, thing, says])
  return part
}

// Behind the box, not over it. The edge stands still and only what is behind it moves: a move of opacity and place alone
// goes on by itself while the page is busy with a long answer, and one the page had to draw was over before its first frame.
function cut(el: HTMLElement, root: HTMLElement) {
  const under = root.getBoundingClientRect().bottom - el.getBoundingClientRect().bottom
  el.style.clipPath = `inset(-24px -6px ${-under}px)`
  return () => { el.style.clipPath = '' }
}

// Its last look, over the place it had: nothing in it can be pressed or read out, and it takes no room.
function goes(root: HTMLElement, el: HTMLElement, hops: boolean, shown: number, ms: number) {
  const tail = document.createElement('div')
  tail.className = 'footer-line activity-out'
  tail.inert = true
  tail.setAttribute('aria-hidden', 'true')
  const count = root.querySelector<HTMLElement>('.strip-count')
  if (count) tail.style.paddingRight = `${count.offsetWidth}px`
  const look = el.cloneNode(true) as HTMLElement, mover = look.firstElementChild as HTMLElement
  tail.append(look)
  root.append(tail)
  inStep(tail)
  cut(look, root)
  const drop = look.getBoundingClientRect().height + root.getBoundingClientRect().bottom - look.getBoundingClientRect().bottom
  const go = hops
    ? mover.animate([
      { transform: 'none', easing: 'cubic-bezier(0.2, 0.8, 0.4, 1)' },
      { transform: `translateY(${-HOP_PX}px)`, offset: 0.42, easing: 'cubic-bezier(0.6, 0, 0.9, 0.4)' },
      { transform: `translateY(${drop}px)` },
    ], { duration: HOP_MS, fill: 'forwards' })
    : mover.animate([
      { opacity: shown, transform: `translateY(${(1 - shown) * RISE_PX}px)` },
      { opacity: 0, transform: `translateY(${RISE_PX}px)` },
    ], { duration: ms, easing: 'ease-in', fill: 'forwards' })
  go.onfinish = go.oncancel = () => tail.remove()
}

export function LinePart({ part, says, children }: { part: RefObject<HTMLSpanElement | null>; says: Says; children: ReactNode }) {
  return <span ref={part} className="line-part" data-says={says} aria-hidden={says === 'ending' || isMark(says) || undefined}><span>{children}</span></span>
}

/** Something that comes to stand beside another and goes again fades where it stands (data-gone, send-way.css). True while
 *  it is to be drawn. */
export function useFades(show: boolean, el: RefObject<HTMLElement | null>) {
  const [, again] = useReducer((n: number) => n + 1, 0)
  const drawn = useRef(show)
  if (show) drawn.current = true
  useLayoutEffect(() => {
    if (show || !drawn.current) return
    const gone = () => { drawn.current = false; again() }
    if (!el.current || document.hidden || reducedMotion()) return gone()
    let on = true
    void moved(el.current).then(() => { if (on) gone() })
    return () => { on = false }
  }, [show, el])
  return drawn.current
}
