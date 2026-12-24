// He reads further up while an agent writes on below: hour after hour of rows he has never seen (on a computer
// about 2,600 of them were 40,000 elements and half a gigabyte of script). The middle of them is not drawn: one empty box as
// tall as they were stands there, so the bar and his place stay as they are, and the newest ones stand at the end.
// Their messages stay in the chat, so they are drawn again from there, a little ahead of him, and nothing is waited for.
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { flushSync } from 'react-dom'
import type { Following } from './follow.ts'

// Rows drawn below the lowest he has seen, and at the end. Fewer than LEAST are not worth a box.
const BELOW = 150
const TAIL = 50
const LEAST = 100
// Drawn again from this many panes away, this many at least with one move.
const REACH = 3
const STEP = 12

type Hold = { from: string; to: string; height: number }

const node = (list: Element, id: string) => list.ownerDocument.getElementById(`m-${id}`)
const top = (el: Element) => el.getBoundingClientRect().top

/** `ids`: each row's message, undefined for a row that is none by itself. `first`: the hold begins after this row.
 *  `off`: he goes to a message, or does something with the list: every row is drawn. */
export function useHeldRows(scroller: RefObject<HTMLElement | null>, follow: Following, ids: Array<string | undefined>, first: number, off: boolean) {
  const [hold, setHold] = useState<Hold | null>(null)
  const box = useRef<HTMLDivElement>(null)
  // The lowest row he has had before him.
  const seen = useRef<string>(undefined)
  const start = hold && !off ? ids.indexOf(hold.from) : -1
  const end = start < 0 ? -1 : ids.indexOf(hold!.to, start)
  const on = end > start && start > first

  // Where the view ends, among the rows that are drawn.
  const lowest = (el: HTMLElement) => {
    const foot = el.getBoundingClientRect().bottom
    for (let i = ids.length - 1; i >= 0; i--) {
      if (on && i >= start && i < end) { i = start; continue }
      const id = ids[i], row = id && node(el, id)
      if (row && top(row) < foot) return i
    }
    return -1
  }

  useLayoutEffect(() => {
    if (hold && !on) setHold(null)
  }, [hold, on])

  useEffect(() => {
    const el = scroller.current
    if (!el) return
    if (follow.state === 'end') return void (seen.current = ids.findLast(Boolean))
    const from = on ? end : seen.current ? ids.indexOf(seen.current) : -1
    if (off || follow.state !== 'free' || !el.clientHeight || ids.length - from < BELOW + TAIL + LEAST) return
    const at = on ? end : Math.max(first, from, lowest(el)) + BELOW
    const a = on ? hold!.to : ids.slice(at, ids.length - TAIL).find(Boolean), b = ids.slice(0, ids.length - TAIL).findLast(Boolean)
    if (!a || !b || ids.indexOf(b) - ids.indexOf(a) < LEAST) return
    const above = node(el, a), below = node(el, b)
    if (!above || !below) return
    const within = (one: Node | null) => Boolean(one && (above.contains(one) || (above.compareDocumentPosition(one) & 4 && below.compareDocumentPosition(one) & 2)))
    // What has his keyboard, his selection or its sound on stays.
    const selected = document.getSelection()
    if (within(document.activeElement) || (selected && !selected.isCollapsed && el.contains(selected.focusNode)) || [...el.querySelectorAll<HTMLMediaElement>('audio, video')].some((m) => !m.paused && within(m))) return
    const height = top(below) - top(above)
    setHold(on ? { ...hold!, to: b, height: hold!.height + height } : { from: a, to: b, height })
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ids, on, off])

  const whole = () => { if (on) flushSync(() => setHold(null)) }
  const all = useRef(whole)
  all.current = whole
  // Everything selected (to copy it) is all he has here, drawn or not.
  useEffect(() => {
    if (!on) return
    const picked = () => {
      const chosen = document.getSelection()
      if (box.current && chosen && !chosen.isCollapsed && chosen.containsNode(box.current, true)) all.current()
    }
    document.addEventListener('selectionchange', picked)
    return () => document.removeEventListener('selectionchange', picked)
  }, [on])

  return {
    on, box, start, end, height: hold?.height ?? 0,
    /** All of them now, for a move of his that can end among them. */
    whole,
    /** The list has moved: rows he comes near are drawn before he is there. */
    scrolled(el: HTMLElement) {
      if (!on) {
        // Rows he went down to and came back from are seen too.
        if (follow.state === 'free' && ids.length > BELOW + TAIL + LEAST) {
          const at = lowest(el)
          if (!seen.current || at > ids.indexOf(seen.current)) seen.current = ids.slice(0, at + 1).findLast(Boolean)
        }
        return
      }
      const mark = box.current?.getBoundingClientRect(), view = el.getBoundingClientRect(), reach = el.clientHeight * REACH
      if (!mark || mark.top - view.bottom > reach || view.top - mark.bottom > reach) return
      // From below, or in the middle of them by the bar: all.
      if (mark.top < view.bottom) return whole()
      const each = mark.height / (end - start), more = Math.max(STEP, Math.ceil((view.bottom + reach - mark.top) / each))
      const to = ids.findIndex((id, i) => id && i >= start + more)
      if (to < 0 || end - to < STEP) return whole()
      flushSync(() => setHold({ ...hold!, from: ids[to]!, height: mark.height - (to - start) * each }))
    },
  }
}
