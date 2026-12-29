// A chat comes in with the rows round his place: the last ones, or from a little above the message he
// read last or the place he left it at, and a screen above what he sees. The rest of what it holds is drawn a few
// rows at a time once it is in and nothing moves. All of it at once kept the page for the time of four frames after
// the tap, for ten screens of rows of which he sees one. In a thread with much new in it most of them lie below him: there an
// empty box stands for those not drawn yet, so its end is as far off as it will be, and nobody takes the last row for the newest.
import { startTransition, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { flushSync } from 'react-dom'
import type { Following } from './follow.ts'
import { whenStill } from './nav-slide.ts'
import { useWhenDrawn } from './useWhenDrawn.ts'

const FEW = 12
// Above a place that is not the end: enough for the row that the view's top cuts.
const ABOVE = 3
// Fewer than this are not worth a step of their own.
const LEAST = 4
// What goes in with one frame: more of them made that frame a long one, just as he starts to read.
const STEP = 6
// A row not drawn yet counts as so many px.
const GUESS = 64

// How tall each message stood the last time its chat was whole on the page, at this width. A chat he comes back to is drawn
// with the rows that fill what he sees and no more: told by their words alone, half of them and most of their letters lay
// out of sight above.
const TALL = 5000
const tall = new Map<string, number>()
let width = 0
const known = (id: string) => (width === innerWidth ? tall.get(id) : undefined)
function keepTall(rows: Iterable<HTMLElement>) {
  if (width !== innerWidth || tall.size > TALL) tall.clear()
  width = innerWidth
  for (const row of rows) tall.set(row.id.slice(2), row.offsetHeight)
}

/** `all`: he goes to a message of his choice, or does something with the list: every row is drawn. */
export function useLateRows(scroller: RefObject<HTMLElement | null>, follow: Following, all: boolean) {
  const [few, setFew] = useState(FEW)
  // Those below his place, his own among them. 0: all.
  const [below, setBelow] = useState(few)
  // For good: the message he went to is no destination any more once he is there.
  const every = useRef(all)
  if (all) every.current = true
  const on = (few > 0 || below > 0) && !every.current
  const [begun] = useState(on ? '' : undefined)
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
  const room = (el: HTMLElement) => (box.current ? box.current.getBoundingClientRect().top - el.getBoundingClientRect().bottom : Infinity)
  const near = (el: HTMLElement) => {
    const is = room(el)
    return is < el.clientHeight ? Math.ceil((el.clientHeight - is) / GUESS) : 0
  }
  // How much of the chat stands above what he sees: by the rows, as room can be made for them there before the offset tells.
  const over = (el: HTMLElement) => el.getBoundingClientRect().top - el.firstElementChild!.getBoundingClientRect().top
  // More than FEW where rows are low: as many as fill what he sees, or a second draw comes before the first picture.
  const more = useRef<number>(undefined)
  // The same above his place, where what lies below it ends before the window does: a few new messages at the end.
  const high = useRef(0)
  // The first picture with rows in it, and what goes in once it is drawn.
  const first = useRef<'waits' | 'drawn'>(undefined)
  const beyond = useRef(() => {})
  return {
    /** Rows are held back. */
    on,
    /** The list says so (`data-late`) from the start, and by itself from then on. */
    begun,
    /** Changes as rows go in above. */
    few: on ? few : 0,
    /** Stands for the rows held back below. */
    box,
    /** All of them now, for a move of his that can end among them. */
    whole: () => { if (on) flushSync(() => { setFew(0); setBelow(0) }) },
    /** The rows to draw, with some held back: from `from` to before `to`, and how tall those below are taken to be.
     * `at`: the row his place is at, or their number for the end. `low`: the least a row can be tall, in px. `rest`: how far down
     * the window that row stands as the chat comes in, in px. */
    part<T>(rows: T[], id: (row: T) => string, at: number, low: (row: T) => number, rest = 0) {
      const row = (key?: string) => (key === undefined ? -1 : rows.findIndex((row) => id(row) === key))
      const least = (row: T) => known(id(row)) ?? low(row)
      // His place as it came in: the message that was new is no more a render later. And the one that is told only then.
      if (!placed.current || at < rows.length) place.current = rows[at] && id(rows[at])
      const mine = row(place.current)
      if (more.current === undefined && rows.length) {
        const by = mine < 0 ? -1 : 1
        const above = mine < 0 ? 0 : rest
        let fill = 0, px = above
        // (The row his place is at counts for nothing: he may stand at its foot, and a tall one would fill the window by itself.)
        for (let i = mine < 0 ? rows.length - 1 : mine; rows[i] !== undefined && px < innerHeight; i += by, fill++) px += i === mine ? 0 : least(rows[i]!)
        more.current = fill - FEW
        let up = 0
        px = Math.min(px, innerHeight) - above
        if (mine >= 0) for (let i = mine - 1; i >= 0 && px < innerHeight; i--, up++) px += least(rows[i]!)
        high.current = Math.max(0, up - ABOVE)
      }
      const fills = more.current ?? 0
      let n = 0
      if (few) {
        const had = row(start.current)
        n = mine < 0 ? rows.length - few - fills : mine - (ABOVE + high.current + few - FEW)
        // Once drawn a row stays, whatever comes in below.
        if (had >= 0) n = Math.min(n, had)
        if (n < LEAST) n = 0
        start.current = rows[n] && id(rows[n])
      }
      const to = full.current || mine < 0 || rows.length - mine - below - fills < LEAST ? rows.length : mine + below + fills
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
      const whenDrawn = useWhenDrawn()
      useLayoutEffect(() => {
        const el = scroller.current
        if (!on || !el) return
        if (!el.hasAttribute('data-late')) el.toggleAttribute('data-late', true)
        return () => whenDrawn(() => el.removeAttribute('data-late'))
      }, [on])
      useLayoutEffect(() => {
        const el = scroller.current
        // All are drawn, by a move of his too: what was still to go in is over with it.
        beyond.current = () => {}
        if (!on || !shown || !el) return
        if (!el.clientHeight) { setFew(0); setBelow(0); return }
        placed.current = true
        full.current = !left.current
        beyond.current = () => {
          // With every frame: a screen below him.
          const more = left.current ? near(el) : 0
          if (more) setBelow(below + more)
          if (!from.current) {
            ready.current = true
            setFew(0)
            if (full.current) setBelow(0)
            return
          }
          // A screen above him, for a flick as it comes in.
          const short = el.clientHeight - over(el)
          if (!ready.current && !(ready.current = short <= 0)) setFew(few + LEAST + Math.ceil((short * count.current) / el.scrollHeight))
        }
        // He sees rows from edge to edge: those beyond go in with the second picture. The first one waited for them, and
        // most chats were drawn twice before it. (A hidden window draws none: there they go in at once.)
        if (first.current === 'drawn' || document.hidden || room(el) < 0 || (from.current && over(el) <= 0)) return beyond.current()
        if (first.current) return
        first.current = 'waits'
        const go = () => flushSync(() => beyond.current())
        requestAnimationFrame(() => requestAnimationFrame(() => {
          first.current = 'drawn'
          if (!el.isConnected) return
          const moves = follow.beforePrepend(el)
          if (moves) void moves.then(go)
          else go()
        }))
      })
      useEffect(() => {
        if (on || !shown) return
        return whenStill(() => {
          const el = scroller.current
          if (el?.clientHeight) keepTall(el.querySelectorAll<HTMLElement>('.message[id^="m-"]'))
        }, true)
      }, [on, shown])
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
        }, true)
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
    return whenStill(() => startTransition(() => setFew(shown + STEP)), true)
  }, [few, shown, total])
  return shown
}
