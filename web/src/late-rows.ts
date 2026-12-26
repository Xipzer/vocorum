// A chat on a phone comes in with the rows round his place: the last ones, or from a little above the message he
// read last or the place he left it at, and a screen above what he sees. The rest of what it holds is drawn a few
// rows at a time once it is in and nothing moves. All of it at once kept the page for the time of four frames after
// the tap, for ten screens of rows of which he sees one.
import { startTransition, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { flushSync } from 'react-dom'
import type { Following } from './follow.ts'
import { whenStill } from './nav-slide.ts'
import { isPhone } from './viewport.ts'

const FEW = 12
// Above a place that is not the end: enough for the row that the view's top cuts.
const ABOVE = 3
// Fewer than this are not worth a step of their own.
const LEAST = 4
// What goes in with one frame: more of them made that frame a long one, just as he starts to read.
const STEP = 6

/** `all`: he goes to a message of his choice, or does something with the list: every row is drawn, as anywhere but a phone. */
export function useLateRows(scroller: RefObject<HTMLElement | null>, follow: Following, all: boolean) {
  const [few, setFew] = useState(() => (isPhone() ? FEW : 0))
  // For good: the message he went to is no destination any more once he is there.
  const every = useRef(all)
  if (all) every.current = true
  const on = few > 0 && !every.current
  const start = useRef<string>(undefined)
  const from = useRef(0)
  const count = useRef(0)
  const ready = useRef(false)
  return {
    /** Rows are held back. */
    on,
    /** Changes as rows go in above. */
    few: on ? few : 0,
    /** All of them now, for a move of his that can end among them. */
    whole: () => { if (on) flushSync(() => setFew(0)) },
    /** The first row to draw, with rows held back. `at`: the row his place is at, or their number for the end. */
    from<T>(rows: T[], id: (row: T) => string, at: number) {
      const had = start.current === undefined ? -1 : rows.findIndex((row) => id(row) === start.current)
      let n = at - (at === rows.length ? few : ABOVE + few - FEW)
      // Once drawn a row stays, whatever comes in below.
      if (had >= 0) n = Math.min(n, had)
      if (n < LEAST) n = 0
      start.current = rows[n] && id(rows[n])
      count.current = rows.length - n
      return (from.current = n)
    },
    /** `shown`: the rows are in the page. His view is held while more go in (useMessageHistory). */
    useRest(shown: boolean) {
      useLayoutEffect(() => {
        const el = scroller.current
        if (!on || !shown || !el) return
        if (!from.current || !el.clientHeight) return setFew(0)
        // Before the first frame: a screen above him, for a flick as it comes in.
        const short = el.clientHeight - el.scrollTop
        if (!ready.current && !(ready.current = short <= 0)) setFew(few + LEAST + Math.ceil((short * count.current) / el.scrollHeight))
      })
      useEffect(() => {
        if (!on) return
        const more = () => startTransition(() => setFew((n) => n && n + STEP))
        const pane = scroller.current?.closest('.chat')
        const next = () => whenStill(() => {
          // He has gone back to the list: it goes on when he is here again.
          if (pane?.hasAttribute('data-covered')) return
          const el = scroller.current, moves = shown && el ? follow.beforePrepend(el) : undefined
          if (moves) void moves.then(more)
          else if (shown) more()
          else setFew(0)
        })
        let off = next()
        const back = new MutationObserver(() => { off(); off = next() })
        if (pane) back.observe(pane, { attributeFilter: ['data-covered'] })
        return () => { off(); back.disconnect() }
      }, [on, few, shown])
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
