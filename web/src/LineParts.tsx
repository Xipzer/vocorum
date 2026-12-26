// How the line over the message box (FooterStatus in Chat.tsx) goes from one thing it says to the next (line-state.ts says
// when). A thing comes up from behind the box and goes down behind it again; the next comes as it goes. Its words may change
// while it stands: only another thing is a move.

import { useEffect, useLayoutEffect, useReducer, useRef, type ReactNode, type RefObject } from 'react'
import { isMark, nextLine, type LineState, type Now, type Says } from './line-state.ts'
import { motionAt, moved, reducedMotion } from './motion.ts'
import { playOver } from './still.ts'
import { TAP_GLIDE } from './text.ts'

// What the run's dots stand for: they empty in place when it rests and its work goes on, and fill when it is back.
const ofRun = (says: Says) => says === 'work' || says === 'ending' || says === 'background'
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
  state.current = { ...next, run: was.run + (ofRun(next.says) && !ofRun(was.says) ? 1 : 0) }
  const { says, at, wait } = next
  useEffect(() => {
    if (wait === undefined) return
    const timer = window.setTimeout(() => { over.current = time + wait + 1; again() }, wait)
    return () => window.clearTimeout(timer)
    // The wait is counted from `at`: drawn again in between, it is the same moment.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [says, at, wait === undefined, now.work])
  return { says, thing: ofRun(says) || isMark(says) ? `run ${state.current.run}` : says }
}

// A thing comes all the way from behind the box and goes all the way back, on the clock the chat glides by when a message
// comes: often both go up together. On a curve that is quick at its start it stood there within 60 ms, and no move was seen
// at all (on an iPhone): from its first tenth to its last, what the eye is to follow takes 100 ms or more.
const MOVE = { duration: TAP_GLIDE.ms, easing: 'ease-in-out' }
const HOP_PX = 9, HOP_MS = 520
// The next thing sets out as the one before goes behind the edge, and is not to be seen until that is gone.
const EARLY_MS = 80

const dotsOf = (el: Element | null) => [...(el?.querySelectorAll<HTMLElement>('.working-dots i') ?? [])]
// Dots drawn anew go on where the ones before them were.
const inStep = (el: Element) => {
  for (const dot of dotsOf(el)) for (const a of dot.getAnimations()) if (a instanceof CSSAnimation && a.playState === 'running') a.startTime = 0
}

/** Moves the line's things as they change. The answer goes on the thing (LinePart). */
export function useLineMotion(slot: RefObject<HTMLElement | null>, thing: string | null, says: Says) {
  const part = useRef<HTMLSpanElement>(null)
  const last = useRef<{ thing: string | null; says: Says; el: HTMLElement | null; come?: Animation } | null>(null)
  // Dots that empty or fill in place: each is somewhere in its rise, and what it looks like there is known only until
  // they change.
  const looks = useRef<{ dots: Keyframe[]; words: HTMLElement } | null>(null)
  if (part.current && last.current && last.current.says !== says && last.current.thing === thing && (says === 'background' || last.current.says === 'background')) looks.current = {
    dots: dotsOf(part.current).map((dot) => { const { opacity, transform } = getComputedStyle(dot); return { opacity, transform } }),
    words: part.current.cloneNode(true) as HTMLElement,
  }
  useLayoutEffect(() => {
    const before = last.current, root = slot.current!, el = part.current
    last.current = { thing, says, el, ...(before?.thing === thing && before.come && { come: before.come }) }
    const was = looks.current
    looks.current = null
    if (was && el && !document.hidden && !reducedMotion()) {
      const { ms: duration, ease: easing } = motionAt(root, '--move', '--ease-out')
      inStep(el)
      dotsOf(el).forEach((dot, i) => was.dots[i] && playOver(dot, [was.dots[i]!, {}], { duration, easing }))
      // Its words go where they stand and the next come there, a moment behind them.
      const tail = tailOf(root, was.words), fade = { duration, easing: 'ease-in-out' }
      was.words.querySelector<HTMLElement>('.run-mark')!.style.visibility = 'hidden'
      const go = was.words.querySelector('.run-words')!.animate([{ opacity: 1 }, { opacity: 0 }], { ...fade, fill: 'forwards' })
      go.onfinish = go.oncancel = () => tail.remove()
      el.querySelector('.run-words')!.animate([{ opacity: 0 }, { opacity: 1 }], { ...fade, delay: duration / 2, fill: 'backwards' })
    }
    // What stands as the chat opens is there with it.
    if (before?.thing === thing || document.hidden || reducedMotion()) return
    if (el) inStep(el)
    if (!before) return
    let after = 0
    // How far it had come when it was told to go: not at all, and there is nothing to take away.
    const shown = before.come && before.come.playState !== 'finished' ? before.come.effect!.getComputedTiming().progress ?? 0 : 1
    if (before.el && shown > 0) {
      const hops = isMark(before.says) && says !== 'work'
      goes(root, before.el, hops, shown)
      after = (hops ? HOP_MS : MOVE.duration) - EARLY_MS
    }
    if (!el) return
    const undo = cut(el, root)
    const come = (el.firstElementChild as HTMLElement).animate([{ transform: `translateY(${behind(el, root)}px)` }, { transform: 'none' }], { ...MOVE, delay: after, fill: 'backwards' })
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

// How far down it is wholly behind the box.
const behind = (el: HTMLElement, root: HTMLElement) => root.getBoundingClientRect().bottom - el.getBoundingClientRect().top

// Its last look, over the place it had: nothing in it can be pressed or read out, and it takes no room.
function tailOf(root: HTMLElement, look: HTMLElement) {
  const tail = document.createElement('div')
  tail.className = 'footer-line activity-out'
  tail.inert = true
  tail.setAttribute('aria-hidden', 'true')
  const count = root.querySelector<HTMLElement>('.strip-count')
  if (count) tail.style.paddingRight = `${count.offsetWidth}px`
  tail.append(look)
  root.append(tail)
  return tail
}
function goes(root: HTMLElement, el: HTMLElement, hops: boolean, shown: number) {
  const look = el.cloneNode(true) as HTMLElement, mover = look.firstElementChild as HTMLElement
  const tail = tailOf(root, look)
  inStep(tail)
  cut(look, root)
  const drop = behind(look, root)
  const go = hops
    ? mover.animate([
      { transform: 'none', easing: 'cubic-bezier(0.2, 0.8, 0.4, 1)' },
      { transform: `translateY(${-HOP_PX}px)`, offset: 0.42, easing: 'ease-in' },
      { transform: `translateY(${drop}px)` },
    ], { duration: HOP_MS, fill: 'forwards' })
    : mover.animate([
      { transform: `translateY(${(1 - shown) * drop}px)` },
      { transform: `translateY(${drop}px)` },
    ], { ...MOVE, fill: 'forwards' })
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

/** The same for what says something: while it goes, what it said last. */
export function useKept<T>(now: T | null, el: RefObject<HTMLElement | null>): T | null {
  const last = useRef(now)
  if (now) last.current = now
  return useFades(Boolean(now), el) ? last.current : null
}
