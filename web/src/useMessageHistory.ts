// Paging is armed by input, not by scroll events: the browser also fires those
// when we open a channel, append messages, restore an anchor or resize a pane.
import { useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { snowflakeGt, store, type ChannelMessages } from './store.ts'
import type { Following } from './follow.ts'

type Anchor = { first: string; node: HTMLElement | null; y: number; height: number }

// Older history is asked for while the reader is still this far from the top (as Discord
// does), so a page is usually in before they reach the edge: no stop and bounce at the top,
// then a jump of the scroll bar when the page lands.
const nearTop = (el: HTMLElement) => el.scrollTop <= Math.max(96, el.clientHeight * 2)
// Filling the pane on opening: the list is to be this much of a pane taller than the pane, in at
// most this many pages (2 * KEEP_AT_BOTTOM messages, which reaching the end does not trim).
const FILL_MARGIN = 0.5
const FILL_PAGES = 7
// It alone switches the browser's scroll anchoring off (data-prepending) while a page it asked
// for is on its way: the list holds the view itself then.
export function useMessageHistory(channel: string, entry: ChannelMessages | undefined, scroller: RefObject<HTMLDivElement | null>, follow: Following) {
  const anchor = useRef<Anchor | null>(null)
  const [state, setState] = useState<'ready' | 'loading' | 'error'>('ready')
  const armed = useRef(0)
  const asked = useRef(0)
  const touchY = useRef(0)
  const fade = useRef(0)
  // Older history the reader asked for while another load of the chat was on its way (a
  // refresh after a reconnect): asked for once that load is in, not dropped.
  const wanted = useRef(false)
  // While the scroll bar is held, no page is added: the thumb follows the pointer only.
  const dragging = useRef(false)

  // Opening a chat fills its pane at the window's real height: older pages load, without the
  // reader asking, until the list overflows the pane by a margin or history ends.
  const [filling, setFilling] = useState(true)
  const filled = useRef(0)

  useLayoutEffect(() => {
    const el = scroller.current
    anchor.current = null; armed.current = 0; dragging.current = false; wanted.current = false; setState('ready')
    filled.current = 0; setFilling(true)
    return () => { clearTimeout(fade.current); if (el) { delete el.dataset.scrolling; delete el.dataset.prepending } }
  }, [channel, scroller])

  const reveal = () => {
    const el = scroller.current
    if (!el) return
    el.dataset.scrolling = 'true'
    clearTimeout(fade.current)
    fade.current = window.setTimeout(() => { delete el.dataset.scrolling }, 700)
  }
  // A page that fills the pane on opening leaves a reader at the newest message there, and so does
  // one his scroll toward the top asked for: a move that left the end has already made the view
  // his, and one that did not (a finger's 2 px wobble in a short chat) leaves him at the newest.
  // Only asking with the button gives him the view where he is.
  const older = async (fill = false, button = false) => {
    const el = scroller.current, first = entry?.list[0]?.id
    if (!fill && el && first && entry?.hasMore && entry.loading && !anchor.current) wanted.current = true
    if (!el || !first || !entry?.hasMore || entry.loading || anchor.current) return
    wanted.current = false
    armed.current = 0
    if (button) follow.release()
    // Use a message's position *in the content*. Someone can keep scrolling
    // during the request without being put back at their old screen position.
    // Not the oldest loaded message: once older ones land above it, it can lose its
    // author header or gain a date divider, which would move everything below it.
    const top = el.getBoundingClientRect().top
    const nodes = [...el.querySelectorAll<HTMLElement>('[id^="m-"]')]
    const node = nodes.find((n) => n.id !== `m-${first}` && n.getBoundingClientRect().top >= top) ?? nodes.find((n) => n.getBoundingClientRect().bottom > top) ?? null
    const capture = { first, node, y: node ? node.getBoundingClientRect().top - top + el.scrollTop : 0, height: el.scrollHeight }
    const mine = ++asked.current
    anchor.current = capture; el.dataset.prepending = 'true'; setState('loading')
    try { await store.loadMessages(channel, { older: true }) }
    catch {
      // The store ends its load before this runs, and the effect below has let go of the
      // anchor by then: the failure belongs to this request as long as no other was made.
      if (asked.current === mine) { anchor.current = null; delete el.dataset.prepending; setState('error') }
    }
  }
  // The skeleton shown while the page loads is taller than the line it replaces: the view stays put.
  useLayoutEffect(() => {
    const a = anchor.current, el = scroller.current
    if (state !== 'loading' || !entry?.loading || !a?.node?.isConnected || !el) return
    const y = a.node.getBoundingClientRect().top - el.getBoundingClientRect().top + el.scrollTop
    if (follow.state !== 'end') follow.scroll(el, el.scrollTop + y - a.y)
    a.y = y
  }, [state, entry?.loading, scroller, follow])
  useLayoutEffect(() => {
    const a = anchor.current, el = scroller.current
    if (!a || !el || !entry || entry.loading) return
    if (snowflakeGt(a.first, entry.list[0]?.id)) {
      const delta = a.node?.isConnected ? a.node.getBoundingClientRect().top - el.getBoundingClientRect().top + el.scrollTop - a.y : el.scrollHeight - a.height
      if (follow.state !== 'end') follow.scroll(el, el.scrollTop + delta)
    }
    anchor.current = null; delete el.dataset.prepending; setState('ready')
  }, [entry, scroller, follow])

  useLayoutEffect(() => {
    if (wanted.current && entry && !entry.loading) void older()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [entry])

  const topUp = useRef(() => {})
  topUp.current = () => {
    const el = scroller.current
    if (!filling || !el?.clientHeight || !entry || entry.loading || anchor.current) return
    // What the messages take, without the skeleton that stands in for the page on its way.
    const tall = el.scrollHeight - (el.querySelector<HTMLElement>('.history-skeleton')?.offsetHeight ?? 0)
    if (tall >= el.clientHeight * (1 + FILL_MARGIN) || state === 'error' || !entry.hasMore || !entry.list.length || filled.current >= FILL_PAGES) return setFilling(false)
    filled.current++
    void older(true)
  }
  useLayoutEffect(() => topUp.current(), [entry, state, filling])
  // The pane can get its height after the chat opens (a panel beside it, the window restored).
  useLayoutEffect(() => {
    const el = scroller.current
    if (!el || !filling) return
    const observer = new ResizeObserver(() => topUp.current())
    observer.observe(el)
    return () => observer.disconnect()
  }, [scroller, filling])

  // A gap's messages go in below its bar; what is above it, and on screen, stays put. One load
  // at a time: while another is on its way this does nothing, and is there to be asked again.
  const fill = async (after: string) => {
    const el = scroller.current
    if (!el || entry?.loading) return
    follow.release()
    el.dataset.prepending = 'true'
    try { await store.fillGap(channel, after) }
    finally { requestAnimationFrame(() => { delete el.dataset.prepending }) }
  }

  const input = (up: boolean) => {
    reveal()
    armed.current = up ? performance.now() + 650 : 0
    if (up && !dragging.current && scroller.current && nearTop(scroller.current)) void older()
  }
  return {
    state, fill,
    older: () => older(false, true),
    // The pane is still being filled: no "Load earlier messages" yet.
    filling: filling && Boolean(entry?.hasMore),
    onWheel: (e: React.WheelEvent) => { if (e.deltaY) input(e.deltaY < 0) },
    onTouchStart: (e: React.TouchEvent) => { touchY.current = e.touches[0]?.clientY ?? 0 },
    onTouchMove: (e: React.TouchEvent) => {
      const y = e.touches[0]?.clientY ?? touchY.current
      if (Math.abs(y - touchY.current) > 1) { input(y > touchY.current); touchY.current = y }
    },
    onPointerDown: (e: React.PointerEvent<HTMLElement>) => {
      // A native desktop scrollbar drag (buttons and message text are not scroll gestures).
      if (e.pointerType !== 'mouse' || e.clientX < e.currentTarget.getBoundingClientRect().right - 12) return
      reveal()
      dragging.current = true
      const release = () => {
        window.removeEventListener('pointerup', release, true)
        window.removeEventListener('pointercancel', release, true)
        dragging.current = false
        input(true)
      }
      window.addEventListener('pointerup', release, true)
      window.addEventListener('pointercancel', release, true)
    },
    key: (key: string, shift: boolean) => {
      if (['Home', 'End', 'PageUp', 'PageDown', 'ArrowUp', 'ArrowDown', ' '].includes(key)) input(['Home', 'PageUp', 'ArrowUp'].includes(key) || key === ' ' && shift)
    },
    scrolled: (el: HTMLElement) => {
      if (dragging.current) reveal()
      else if (performance.now() < armed.current && nearTop(el)) void older()
    },
  }
}
