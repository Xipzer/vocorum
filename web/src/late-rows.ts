// A chat on a phone comes in with the rows round his place: the last ones, or from a little above the message he
// read last or the place he left it at, and a screen above what he sees. The rest of what it holds is drawn a few
// rows at a time once it is in and nothing moves. All of it at once kept the page for the time of four frames after
// the tap, for ten screens of rows of which he sees one. In a thread with much new in it most of them lie below him: there an
// empty box stands for those not drawn yet, so its end is as far off as it will be, and nobody takes the last row for the newest.
import { startTransition, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { flushSync } from 'react-dom'
import type { Following } from './follow.ts'
import { whenStill } from './nav-slide.ts'

const FEW = 12
// Above a place that is not the end: enough for the row that the view's top cuts.
const ABOVE = 3
// Fewer than this are not worth a step of their own.
const LEAST = 4
// What goes in with one frame: more of them made that frame a long one, just as he starts to read.
const STEP = 6
// A row not drawn yet counts as so many px.
const GUESS = 64

/** `all`: he goes to a message of his choice, or does something with the list: every row is drawn, as anywhere but a phone. */
export function useLateRows(scroller: RefObject<HTMLElement | null>, follow: Following, all: boolean) {
  const [few, setFew] = useState(FEW)
  // Those below his place, his own among them. 0: all.
  const [below, setBelow] = useState(few)
  // For good: the message he went to is no destination any more once he is there.
  const every = useRef(all)
  if (all) every.current = true
  const on = (few > 0 || below > 0) && !every.current
  const start = useRef<string>(undefined)
  const from = useRef(0)
  const count = useRef(0)
  const ready = useRef(false)
  // The row his place is at: what is held below is counted from it.
  const place = useRef<string>(undefined)
  const placed = useRef(false)
  const left = useRef(0)
  // Of what is in the page nothing below is held any more: what comes in from now on is drawn.
  const full = useRef(false)
  const box = useRef<HTMLDivElement>(null)
  // A box less than a screen below him: what is missing there.
  const near = (el: HTMLElement) => {
    const room = box.current ? box.current.getBoundingClientRect().top - el.getBoundingClientRect().bottom : Infinity
    return room < el.clientHeight ? Math.ceil((el.clientHeight - room) / GUESS) : 0
  }
  return {
    /** Rows are held back. */
    on,
    /** Changes as rows go in above. */
    few: on ? few : 0,
    /** Stands for the rows held back below. */
    box,
    /** All of them now, for a move of his that can end among them. */
    whole: () => { if (on) flushSync(() => { setFew(0); setBelow(0) }) },
    /** The rows to draw, with some held back: from `from` to before `to`, and how tall those below are taken to be.
     * `at`: the row his place is at, or their number for the end. */
    part<T>(rows: T[], id: (row: T) => string, at: number) {
      const row = (key?: string) => (key === undefined ? -1 : rows.findIndex((row) => id(row) === key))
      // His place as it came in: the message that was new is no more a render later. And the one that is told only then.
      if (!placed.current || at < rows.length) place.current = rows[at] && id(rows[at])
      const mine = row(place.current)
      let n = 0
      if (few) {
        const had = row(start.current)
        n = mine < 0 ? rows.length - few : mine - (ABOVE + few - FEW)
        // Once drawn a row stays, whatever comes in below.
        if (had >= 0) n = Math.min(n, had)
        if (n < LEAST) n = 0
        start.current = rows[n] && id(rows[n])
      }
      const to = full.current || mine < 0 || rows.length - mine - below < LEAST ? rows.length : mine + below
      left.current = rows.length - to
      count.current = rows.length - n
      return { from: (from.current = n), to, height: left.current * GUESS }
    },
    /** The list has moved: rows he comes near are drawn before he is there. */
    scrolled(el: HTMLElement) {
      const more = on && left.current ? near(el) : 0
      if (more) flushSync(() => setBelow((n) => n + more + STEP))
    },
    /** `shown`: the rows are in the page. His view is held while more go in (useMessageHistory). */
    useRest(shown: boolean) {
      // A computer's browser holds the view by itself, which would move it twice. It does so as it draws the frame, so not
      // until the one with the last of them is drawn.
      useLayoutEffect(() => {
        const el = scroller.current
        if (!on || !el) return
        el.toggleAttribute('data-late', true)
        return () => { requestAnimationFrame(() => requestAnimationFrame(() => el.removeAttribute('data-late'))) }
      }, [on])
      useLayoutEffect(() => {
        const el = scroller.current
        if (!on || !shown || !el) return
        if (!el.clientHeight) { setFew(0); setBelow(0); return }
        // Before the first frame, and with every one after it: a screen below him.
        const more = left.current ? near(el) : 0
        placed.current = true
        full.current = !left.current
        if (more) setBelow(below + more)
        if (!from.current) {
          ready.current = true
          setFew(0)
          if (full.current) setBelow(0)
          return
        }
        // Before the first frame: a screen above him, for a flick as it comes in.
        const short = el.clientHeight - el.scrollTop
        if (!ready.current && !(ready.current = short <= 0)) setFew(few + LEAST + Math.ceil((short * count.current) / el.scrollHeight))
      })
      useEffect(() => {
        if (!on) return
        // First what he reads on to.
        const more = () => startTransition(() => (left.current ? setBelow((n) => n + STEP) : setFew((n) => n && n + STEP)))
        const pane = scroller.current?.closest('.chat')
        const next = () => whenStill(() => {
          // He has gone back to the list: it goes on when he is here again.
          if (pane?.hasAttribute('data-covered')) return
          const el = scroller.current, moves = shown && el && !left.current ? follow.beforePrepend(el) : undefined
          if (moves) void moves.then(more)
          else if (shown) more()
          else { setFew(0); setBelow(0) }
        })
        let off = next()
        const back = new MutationObserver(() => { off(); off = next() })
        if (pane) back.observe(pane, { attributeFilter: ['data-covered'] })
        return () => { off(); back.disconnect() }
      }, [on, few, below, shown])
    },
  }
}

// The lowest row of such a list, in px.
const LOW = 72

/** How many of a page's `total` rows to draw: a screen of them as it comes in, the rest below them a few at a time once
 * nothing moves. `need`: rows that must be there at once, for the place he left. `low`: the lowest of them, in px. */
export function useFirstRows(on: boolean, total: number, need = 0, low = LOW) {
  const [few, setFew] = useState(() => (on ? Math.ceil(innerHeight / low) : Infinity))
  // Once drawn a row stays, also when his place is given back and needs nothing any more.
  const most = useRef(0)
  const shown = (most.current = Math.max(few, need, most.current))
  useEffect(() => {
    if (!total || few === Infinity) return
    if (shown >= total) return setFew(Infinity)
    return whenStill(() => startTransition(() => setFew(shown + STEP)))
  }, [few, shown, total])
  return shown
}
