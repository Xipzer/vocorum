// Where he was in a list he opened a message from (Search, the Inbox's Mentions and a phone's
// Notifications, Bookmarks, Pins): the row he picked and where it stood, kept as the list closes for the
// jump, for that list's next opening (Back reopens it, App.tsx). One place for every list, the last left:
// taken once, by the list it names. Not a copy of the message and not an absolute scroll alone: the
// row's id and its offset in the list's body.
import { useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { store } from './store.ts'
import { TAB_MEMORY_MS } from './tab-memory.ts'

export type ListPlace<T = undefined> = { list: string; id: string; y: number; top: number; access?: number; at: number; extra: T }
let kept: ListPlace<unknown> | undefined
store.onViewerChange(() => { kept = undefined })

/** The row `id` was picked in `list`, whose scrolling body is `body`: keep where it stood. */
export function keepPlace<T = undefined>(list: string, body: HTMLElement | null | undefined, row: Element | null | undefined, id: string, extra?: T) {
  kept = body && row
    ? { list, id, y: row.getBoundingClientRect().top - body.getBoundingClientRect().top, top: body.scrollTop, access: store.data.accessVersion, at: performance.now(), extra }
    : undefined
}

/** The place kept for `list`, once: within the time a list keeps its tab, under the same access. Another
 * list's opening leaves it (the Inbox asks for its Bookmarks and its Mentions place as it opens). */
export function takePlace<T = undefined>(list: string): ListPlace<T> | undefined {
  const k = kept
  if (k?.list !== list) return
  kept = undefined
  return k.access === store.data.accessVersion && performance.now() - k.at < TAB_MEMORY_MS ? (k as ListPlace<T>) : undefined
}

/** The place that waits for `list`'s next opening, left there (a list on a page of its own opens that page for it). */
export const placeFor = <T = undefined>(list: string) => kept?.list === list && kept.access === store.data.accessVersion && performance.now() - kept.at < TAB_MEMORY_MS ? (kept as ListPlace<T>) : undefined

/** Put a kept row back where it stood in `body`, or the list where it was when the row is gone. */
export function restorePlace(body: HTMLElement, place: { id: string; y: number; top: number }, row: Element | null) {
  body.scrollTop = row ? body.scrollTop + (row.getBoundingClientRect().top - body.getBoundingClientRect().top) - place.y : place.top
}

/** What scrolls a list's body: itself, or on a chat's own page the page around it. */
export function scrollerOf(body: HTMLElement) {
  for (let el: HTMLElement | null = body; el; el = el.parentElement) {
    if (el.scrollHeight > el.clientHeight && /auto|scroll/.test(getComputedStyle(el).overflowY)) return el
  }
  return body
}

/** The row `id` was picked: its row is the nearest `[data-place]` around `from`, in that list's body. */
export function keepFrom<T = undefined>(list: string, from: Element, id: string, extra?: T) {
  const row = from.closest('[data-place]'), body = row?.closest<HTMLElement>('.panel-body')
  keepPlace(list, body && scrollerOf(body), row, id, extra)
}

/** A list with rows marked `data-place` comes back where it was left, once its rows are drawn. */
export function usePlaceBack(list: string, body: RefObject<HTMLElement | null>, drawn: boolean) {
  const place = useRef<ListPlace | undefined | null>(null)
  if (place.current === null) place.current = takePlace(list)
  const [placed, setPlaced] = useState(false)
  useLayoutEffect(() => {
    const at = place.current, el = body.current
    if (!at || !el || !drawn) return
    // A computer's popout is hidden until it has its place, and has not its height yet: nothing in it scrolls. The
    // pass that places it draws it once more.
    if (!placed && getComputedStyle(el).visibility === 'hidden') return setPlaced(true)
    place.current = undefined
    restorePlace(scrollerOf(el), at, el.querySelector(`[data-place="${CSS.escape(at.id)}"]`))
  }, [drawn, placed])
}
