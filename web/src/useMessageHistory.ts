// Paging is armed by input, not by scroll events alone: the browser also fires those
// when we open a channel, append messages, restore an anchor or resize a pane.
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { snowflakeGt, store, type ChannelMessages } from './store.ts'
import { hubAway } from './writes.ts'
import { onBack } from './hub-away.ts'
import { historyLanded, historyMoved } from './history-record.ts'
import { isEnd, listTop, seenTop, SYSTEM_GLIDE, type Following } from './follow.ts'
import { travellingList } from './scroll-anchor.ts'

// `gap`: held for a page loading into the gap before this message, which can land above or below what is on screen.
// `ran`: the list has run to its top since (the status bar's tap), away from the rows he saw then.
// `above`: held for rows the chat has and draws only now, from when that number was this.
type Anchor = { rows: Array<{ node: HTMLElement; y: number }>; scroll?: number; gap?: string; ran?: string; arrived?: true; count?: number; above?: number }

// The first row after a page boundary can gain a date or lose its header.
// Prefer a whole row beyond it. Keep neighbours at their own content offsets
// in case that message disappears while the request is in flight.
function capture(el: HTMLElement, boundary?: string, target?: HTMLElement): Anchor {
  const top = seenTop(el)
  const nodes = [...el.querySelectorAll<HTMLElement>('[id^="m-"]')]
  const whole = boundary ? nodes.find(n => n.id !== `m-${boundary}` && n.getBoundingClientRect().top >= top) : undefined
  const row = target ?? whole ?? nodes.find(n => n.getBoundingClientRect().bottom > top)
  if (!row) return { rows: [] }
  const index = nodes.indexOf(row)
  const nearby = index < 0 ? [row] : nodes.slice(index, index + 3)
  if (nearby.length === 1 && index > 0) nearby.push(nodes[index - 1]!)
  const offset = el.scrollTop - listTop(el)
  return { rows: nearby.map(node => ({ node, y: node.getBoundingClientRect().top + offset })) }
}

const inView = (a: Anchor, el: HTMLElement) => {
  const view = el.getBoundingClientRect(), at = a.rows.find(({ node }) => el.contains(node))?.node.getBoundingClientRect()
  return !at || (at.bottom > view.top && at.top < view.bottom)
}

// Older history is asked for while the reader is still this far from the top (as Discord
// does), so a page is usually in before they reach the edge: no stop and bounce at the top,
// then a jump of the scroll bar when the page lands. Where the system runs the glide (follow.ts) a
// page can only join once it has ended, so more of a stroke's way is to be there before he makes it.
const REACH = SYSTEM_GLIDE ? 3 : 2
const reach = (el: HTMLElement) => Math.max(96, el.clientHeight * REACH)
const nearTop = (el: HTMLElement) => el.scrollTop <= reach(el)
/** At the newest message: the oldest row that has to stay, so that no page above is wanted at once again. Undefined
 *  while all of them have to: in a chat of folded steps four hundred messages are less than a tall window asks for. */
export const oldestNeeded = (el: HTMLElement) => {
  const foot = el.getBoundingClientRect().top - el.scrollTop + el.scrollHeight - el.clientHeight - reach(el)
  return [...el.querySelectorAll<HTMLElement>('[id^="m-"]')].findLast((row) => row.getBoundingClientRect().top < foot)?.id.slice(2)
}
// Filling the pane on opening: the list is to be this much of a pane taller than the pane, in at
// most this many pages (2 * KEEP_AT_BOTTOM messages, which reaching the end does not trim).
const FILL_MARGIN = 0.5
const FILL_PAGES = 7
// An agent's steps fold, so a page can be a few rows, far less than `reach`. Once he has opened a chat, and after
// each move of his up, pages come until that much is ready above him: one at a time, each only after a moment in
// which nothing has moved, and no more than this many (every page makes the open chat heavier).
const RESERVE_PAGES = 4
const QUIET = 300
// While he moves up, the next pages are asked for already and held (store.readAhead) until the list rests: rows go in
// only then, and a slow hub's wait is over by that time. As far as one long stroke goes, and no more messages than this.
const AHEAD = 10
const AHEAD_MOST = 200
// Not asked for again at once when it failed: the page he comes to says so.
const AHEAD_AGAIN = 5000
// It alone switches the browser's scroll anchoring off (data-prepending) while a page it asked
// for is on its way: the list holds the view itself then. `paused`: he is not at his place in the chat
// yet, so nothing is asked for from where he is. A question, as a move of his ends it with no render between.
// `above`: changes as rows the chat has, and did not draw at first, go in above (late-rows.ts).
export function useMessageHistory(channel: string, entry: ChannelMessages | undefined, scroller: RefObject<HTMLDivElement | null>, follow: Following, anchored: (el: HTMLDivElement) => void, takeShift: (el: HTMLDivElement) => number, paused: () => boolean = () => false, above = 0) {
  const pausing = paused()
  const anchor = useRef<Anchor | null>(null)
  const [state, setState] = useState<'ready' | 'loading' | 'error'>('ready')
  const armed = useRef(0)
  const asked = useRef(0)
  const touchY = useRef(0)
  const fade = useRef(0)
  // Older history the reader asked for while another load of the chat was on its way (a
  // refresh after a reconnect): asked for once that load is in, not dropped.
  const wanted = useRef(false)
  const spare = useRef(RESERVE_PAGES)
  const quiet = useRef<number>(undefined)
  const moved = useRef(0)
  const top = useRef(0)
  // While the scroll bar is held, no page is added: the thumb follows the pointer only.
  const dragging = useRef(false)

  // Opening a chat fills its pane at the window's real height: older pages load, without the
  // reader asking, until the list overflows the pane by a margin or history ends. So does a
  // cut that lets its older rows go while it is shown (Jump to present, reaching the newest
  // after reading far back): fifty messages can fold into a few rows.
  const [filling, setFilling] = useState(true)
  const fillPosition = useRef<{ node: HTMLElement; top: number } | null>(null)
  const filled = useRef(0)
  const refill = () => {
    armed.current = 0
    spare.current = RESERVE_PAGES
    wanted.current = rising.current = false
    filled.current = 0
    fillPosition.current = null
    setFilling(true)
  }
  const span = useRef<{ first?: string; last?: string }>({})
  const fillRead = useRef(0)
  const [fillTurn, setFillTurn] = useState(0)
  // The gap (by the message it follows) whose page could not be loaded: it waits for a retry.
  const [failed, setFailed] = useState<string>()
  // The note that a page failed is not as high as what stood in its place: what he reads stays where it is as the
  // one takes the other's. Held for the messages as they are then: with others, they hold him themselves.
  const noted = useRef<{ held: Anchor; page?: ChannelMessages } | null>(null)
  const stay = () => { noted.current = scroller.current && { held: capture(scroller.current), page: store.data.messages[channel] } }
  /** `clear` takes the note away once the hub or he is back, when the list has come to rest: a position written
   *  while it glides (a trackpad's glide is the system's own) would end the glide there. */
  const whenBack = (clear: () => void) => {
    let current = true
    const still = () => {
      if (!current) return
      const moving = scroller.current && follow.beforePrepend(scroller.current)
      if (moving) return void moving.then(still)
      stay()
      clear()
    }
    const off = onBack(still)
    return () => { current = false; off() }
  }
  // A page asked for while the hub was away can be known to have failed only once it is back (its answer waits for the
  // list to rest): nothing would take its note away then. It is asked for again instead.
  const backs = useRef(0)
  useEffect(() => onBack(() => { backs.current++ }), [])
  // The store ends a failed load (its render can run the effects below) before the failure
  // reaches this hook: until it does, the gap is not asked for again, or a gap that keeps
  // failing is asked for without end and never offers its line.
  const pending = useRef<string | undefined>(undefined)
  // It is asked for again by itself when the hub or he is back, and when he taps its line.
  useEffect(() => (failed ? whenBack(() => setFailed(undefined)) : undefined), [failed])
  // So is an older page: a chat opened without the hub stood at "Could not load history" long after it was back.
  useEffect(() => (state === 'error' ? whenBack(() => setState((now) => (now === 'error' ? 'ready' : now))) : undefined), [state])

  useLayoutEffect(() => {
    const el = scroller.current
    anchor.current = null; dragging.current = false; pending.current = undefined; setFailed(undefined)
    span.current = {}; fillRead.current = 0; setState('ready'); refill()
    return () => { clearTimeout(fade.current); if (el) { delete el.dataset.scrolling; delete el.dataset.prepending } }
  }, [channel, scroller])

  // The same newest message with older rows gone is a cut, not a new window: a jump's window
  // changes the newest too, and places the reader itself.
  useLayoutEffect(() => {
    const was = span.current, list = entry?.list
    span.current = { first: list?.[0]?.id, last: list?.at(-1)?.id }
    if (!was.last || was.last !== span.current.last || !snowflakeGt(span.current.first, was.first)) return
    // An older page that failed belonged to rows that are gone now: it does not stop this one.
    setState((now) => now === 'error' ? 'ready' : now)
    if (!filling) refill()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [entry?.list])

  useEffect(() => store.show(channel, gap => {
    const el = scroller.current
    if (!el) return
    // Other callers (an unread jump, a saved place, the Workspace) can bring
    // history into this pane without asking this hook to start the request.
    if (!anchor.current) {
      const first = gap?.before ?? store.data.messages[channel]?.list[0]?.id
      if (!first) return
      anchor.current = capture(el, first)
      el.dataset.prepending = 'true'
    }
    anchor.current.arrived = true
    anchor.current.count = store.data.messages[channel]?.list.length
    // The store asks again after the last moving pane has settled. Save the
    // actual offset here, including movement not yet reported by a scroll event.
    anchor.current.scroll = el.scrollTop
    if (gap) {
      const mark = el.querySelector<HTMLElement>(`[data-gap="${CSS.escape(gap.after)}"]`)
      if (!mark || mark.getBoundingClientRect().top >= el.getBoundingClientRect().bottom) return
    }
    return follow.beforePrepend(el, true)
  }), [channel, scroller, follow])

  // An iPhone or iPad shows and hides its own bar, and glides on by itself after a short stroke: nothing about the
  // list is changed under it, as for any other list there.
  const reveal = () => {
    const el = scroller.current
    if (!el || SYSTEM_GLIDE) return
    if (!el.dataset.scrolling) el.dataset.scrolling = 'true'
    clearTimeout(fade.current)
    fade.current = window.setTimeout(() => { delete el.dataset.scrolling }, 700)
  }
  // Messages missing between him and the top (a gap): he comes to them first, so they are loaded first
  // (nearGap). One whose page failed waits for him, and holds nothing up.
  const holeAbove = (el: HTMLElement) => {
    const foot = el.getBoundingClientRect().bottom
    return [...el.querySelectorAll<HTMLElement>('[data-gap]')].some((mark) => mark.dataset.gap !== failed && mark.getBoundingClientRect().top < foot)
  }
  // A page that fills the pane on opening leaves a reader at the newest message there, and so does
  // one his scroll toward the top asked for: a move that left the end has already made the view
  // his, and one that did not (a finger's 2 px wobble in a short chat) leaves him at the newest.
  // Only asking with the button gives him the view where he is.
  const older = async (fill = false, button = false) => {
    const el = scroller.current, first = entry?.list[0]?.id
    if (el && !fill && !button && (paused() || holeAbove(el))) return
    if (!fill && el && first && entry?.hasMore && ((entry.loading && !anchor.current) || anchor.current?.gap)) wanted.current = true
    if (!el || !first || !entry?.hasMore || entry.loading || anchor.current) return
    wanted.current = false
    armed.current = 0
    // A native upward scroll can precede its scroll event. Give the reader
    // that move before the skeleton correction records a new scrollTop.
    if (button) follow.release()
    else if (!fill) follow.leave(el)
    const mine = ++asked.current, met = backs.current
    // The store ends a failed load, and the hold lets go, before the failure reaches the catch
    // below: a fill page is not asked again meanwhile, so a failure shows its line to try again.
    if (fill) fillRead.current = mine
    const held = capture(el, first)
    anchor.current = held; el.dataset.prepending = 'true'
    // The placeholder and its replacement both change the native scroll range.
    // When the response is ready first there is no need to draw a placeholder.
    const ready = !fill && !button ? follow.beforePrepend(el) : undefined
    if (ready) void ready.then(() => {
      if (!held.arrived && mine === asked.current && anchor.current === held && scroller.current === el) setState('loading')
    })
    else setState('loading')
    try { await store.loadMessages(channel, { older: true }) }
    catch (e) {
      // The store ends its load before this runs, and the effect below has let go of the
      // anchor by then: the failure belongs to this request as long as no other was made.
      if (asked.current === mine) { anchor.current = null; delete el.dataset.prepending; stay(); setState(hubAway(e) && backs.current !== met ? 'ready' : 'error') }
    } finally {
      // In the same render as a failure, so the fill stops at it.
      if (fillRead.current === mine) { fillRead.current = 0; setFillTurn((n) => n + 1) }
    }
  }
  // Rows of its own go in above with this render: what is in view stays, as when an older page lands.
  const drew = useRef(above)
  if (drew.current !== above && drew.current && !anchor.current && scroller.current) anchor.current = { ...capture(scroller.current), above: drew.current }
  drew.current = above
  // Read before the commit changes the rows: a native move can be ahead of its scroll event.
  if (anchor.current && scroller.current) {
    anchor.current.scroll = scroller.current.scrollTop
    // He can have read on across the gap while its page was on its way. What he sees now is held: the
    // rows he saw when it was asked for are on its other side, and would take him back to them.
    // Nor a row he has since left below: one between them that grows as the page lands (an answer that finds what it
    // answers) would push up what he reads.
    const since = anchor.current.gap ?? anchor.current.ran ?? (inView(anchor.current, scroller.current) ? undefined : span.current.first)
    if (since && entry && !entry.loading) anchor.current.rows = capture(scroller.current, since).rows
  }
  // As it stands now: the list can have been put at his place since the pane was full.
  if (!filling && fillPosition.current) fillPosition.current.top = fillPosition.current.node.getBoundingClientRect().top
  // Offset changes above the reader even at the end, both when the taller
  // skeleton appears and when the page lands. Under a finger keep() yields
  // instead of following new content. A prepend must not look like a move
  // away from the end, or swallow the reader's own scroll during the load.
  const keepAnchor = (a: Anchor, el: HTMLDivElement, loading: boolean, adjust: boolean) => {
    // A deletion can land before the page. Correct that render too, using
    // the first surviving row, never total height (a reply may grow below).
    const offset = el.scrollTop - listTop(el)
    let delta: number | undefined
    for (const held of a.rows) {
      if (!el.contains(held.node)) {
        const replacement = held.node.id && el.querySelector<HTMLElement>(`#${CSS.escape(held.node.id)}`)
        if (!replacement) continue
        held.node = replacement
      }
      const y = held.node.getBoundingClientRect().top + offset
      delta ??= y - held.y
      held.y = y
    }
    if (delta && adjust) {
      // Removing the placeholder can clamp scrollTop inside this commit, in WebKit even when
      // the page that replaces it ends up taller. Correct from the offset before the commit.
      const top = Math.max(el.scrollTop, a.scroll ?? 0)
      follow.scroll(el, top + delta)
      // The row hold runs in this same commit. Its next comparison starts
      // after this correction, even before the browser reports the scroll.
      anchored(el)
    }
    if (loading) a.scroll = el.scrollTop
  }
  useLayoutEffect(() => {
    const a = anchor.current, el = scroller.current
    if (!a || !el || !entry) return
    // Edits can move a held row before the page arrives. As with the page,
    // let the wheel finish, then measure all changes once against the same
    // row. The next layout or a new destination takes over this work.
    const ready = entry.loading && follow.wheelMoved(el) && follow.beforePrepend(el)
    if (ready) {
      // The rows were captured after any edits earlier in this wheel.
      // Include that shift in the same comparison as later changes.
      const shift = takeShift(el)
      if (shift) for (const row of a.rows) row.y -= shift
      let current = true
      const viewer = store.viewerGuard()
      const settled = () => {
        if (!current || !viewer() || anchor.current !== a || scroller.current !== el ||
            !el.isConnected || store.data.messages[channel] !== entry || !entry.loading) return
        const moving = follow.beforePrepend(el)
        if (moving) return void moving.then(settled)
        a.scroll = el.scrollTop
        keepAnchor(a, el, true, follow.wheelMoved(el) && follow.state === 'free' && el.scrollTop > 0 &&
          !follow.holding(el) && !el.closest('[data-covered]') && document.visibilityState === 'visible')
      }
      void ready.then(settled)
      return () => { current = false }
    }
    const own = a.above !== undefined
    if (own) {
      follow.above(el)
      a.scroll = undefined
    }
    keepAnchor(a, el, entry.loading, !entry.loading || own || !follow.holding(el))
    if (own ? a.above === above : entry.loading) return
    if (a.arrived) historyLanded(el, follow.cut ? 'edge' : 'rest', entry.list.length - (a.count ?? entry.list.length))
    follow.cut = false
    anchor.current = null; delete el.dataset.prepending
    if (!a.gap && !own) setState('ready')
  }, [entry, state, scroller, follow, above])

  useLayoutEffect(() => {
    const note = noted.current, el = scroller.current
    noted.current = null
    if (note && el && note.page === entry) keepAnchor(note.held, el, false, !follow.holding(el))
  })

  useLayoutEffect(() => {
    if (wanted.current && entry && !entry.loading) void older()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [entry])

  // The opening placeholder goes away one render after the last prepend. A
  // stream can have grown below a held reader in the meantime. The browser
  // clamps scrollTop when the placeholder disappears, erasing that distance.
  useLayoutEffect(() => {
    if (filling) return
    const saved = fillPosition.current, el = scroller.current
    fillPosition.current = null
    // Asked now, not as the pane was found full: the chat is put at the message he read last in between.
    if (!saved || follow.state !== 'free' || !el?.contains(saved.node)) return
    const delta = saved.node.getBoundingClientRect().top - saved.top
    if (delta) {
      follow.scroll(el, el.scrollTop + delta)
      anchored(el)
    }
  }, [filling, scroller, follow])
  const topUp = useRef(() => {})
  topUp.current = () => {
    const el = scroller.current
    if (paused() || !filling || !el?.clientHeight || !entry || anchor.current || fillRead.current || (entry.loading && !entry.kept)) return
    // What the messages take, without the skeleton that stands in for the page on its way.
    const tall = el.scrollHeight - (el.querySelector<HTMLElement>('.history-skeleton:not(.history-gap *)')?.offsetHeight ?? 0)
    // A saved page can already fill the view while its refresh is in flight.
    // Drop the top placeholder now, while still following the saved tail. If
    // we wait for a gap to open below it, removing it moves the reader too.
    if (tall >= el.clientHeight * (1 + FILL_MARGIN) || state === 'error' || !entry.hasMore || !entry.list.length || filled.current >= FILL_PAGES) {
      const node = entry.hasMore && el.querySelector<HTMLElement>('[id^="m-"]')
      if (node) fillPosition.current = { node, top: node.getBoundingClientRect().top }
      return setFilling(false)
    }
    if (entry.loading) return
    filled.current++
    void older(true)
  }
  useLayoutEffect(() => topUp.current(), [entry, state, filling, fillTurn, pausing])
  // The pane can get its height after the chat opens (a panel beside it, the window restored).
  useLayoutEffect(() => {
    const el = scroller.current
    if (!el || !filling) return
    const observer = new ResizeObserver(() => topUp.current())
    observer.observe(el)
    return () => observer.disconnect()
  }, [scroller, filling])

  const holeUp = (el: HTMLElement) => { const gap = gapFrom.current(el); return gap?.fromNewer ? gap : undefined }
  const reserve = useRef(() => {})
  reserve.current = () => {
    const el = scroller.current
    if (quiet.current || !el || !spare.current || filling || !entry?.list.length || !(holeUp(el) || (state !== 'error' && entry.hasMore && (nearTop(el) || holds())))) return
    quiet.current = window.setTimeout(() => {
      quiet.current = undefined
      const el = scroller.current
      if (!el?.isConnected || !el.clientHeight || el.closest('[data-covered]') || document.visibilityState !== 'visible') return
      // Something moves, or another page is on its way: when that has been over for a moment.
      if (follow.handOn() || dragging.current || typeof follow.state === 'object' || performance.now() - moved.current < QUIET || paused()) return void reserve.current()
      ready.current()
    }, QUIET)
  }
  const ready = useRef(() => {})
  ready.current = () => {
    const el = scroller.current
    if (!el || !spare.current || filling || !entry || entry.loading || anchor.current) return
    // The messages missing on his way up come before the ones above them: away for more than a page, he came to that
    // hole with his first flick from the newest message, and read an outline with the V in the middle of the chat
    // (R166).
    const hole = holeUp(el)
    if (!hole && (state === 'error' || !entry.hasMore || !(nearTop(el) || holds()))) return
    spare.current--
    void (hole ? fill(hole.after, hole.fromNewer) : older())
  }
  const rising = useRef(false)
  const askedNot = useRef(0)
  const ahead = useRef(() => {})
  ahead.current = () => {
    const el = scroller.current, page = store.data.messages[channel]
    if (!rising.current || !el?.clientHeight || !page?.list.length || page.kept || page.initialPending || filling || paused() || landing.current || dragging.current || performance.now() < askedNot.current) return
    const hole = holeUp(el), gap = hole && page.gaps?.find((g) => g.after === hole.after)
    if (gap ? page.staleFrom === gap.after : state === 'error' || !page.hasMore) return
    const before = gap?.before ?? page.list[0]!.id
    const held = store.heldAhead(channel, before) * el.scrollHeight / page.list.length
    if ((hole?.distance ?? el.scrollTop) + held > el.clientHeight * AHEAD) return
    void store.readAhead(channel, before, AHEAD_MOST, gap?.after)?.then(() => ahead.current(), () => { askedNot.current = performance.now() + AHEAD_AGAIN })
  }
  /** What is held lands once he rests, near or not: his next stroke has it before it. */
  const holds = () => {
    const first = store.data.messages[channel]?.list[0]?.id
    return Boolean(first && store.heldAhead(channel, first))
  }
  // As the chat has opened, and as each page lands.
  useEffect(() => reserve.current(), [entry, filling, state, pausing])
  useEffect(() => () => window.clearTimeout(quiet.current), [])

  // Messages missing between two loaded stretches (a gap: store.ts) are never left for the reader
  // to load. A gap near the view, within the reach older history is asked for at, loads by itself,
  // one page at a time and the nearest gap first, from the side the reader is on: below it, the
  // page next above him; above it, the page next below. What is on screen stays where it is as
  // the page lands, whichever side that is; held as for older history.
  const fill = async (after: string, fromNewer: boolean) => {
    const el = scroller.current, first = entry?.list[0]?.id
    if (!el || !first || entry?.loading || anchor.current || pending.current) return
    const next = entry.gaps?.find((g) => g.after === after)?.before
    if (!next) return
    const held: Anchor = { ...capture(el, next), gap: next }
    const was = store.data.messages[channel]
    const mine = ++asked.current, met = backs.current
    anchor.current = held; el.dataset.prepending = 'true'; pending.current = after
    const release = () => { if (anchor.current === held) { anchor.current = null; delete el.dataset.prepending } }
    try {
      await store.fillGap(channel, after, fromNewer)
      pending.current = undefined
      // The store had another load on its way and did nothing: nothing will land to let go of the hold.
      if (store.data.messages[channel] === was) release()
      // The next page of the same gap, held back while this one landed.
      else nearGap.current()
    } catch (e) {
      pending.current = undefined
      release()
      if (mine === asked.current) {
        stay()
        if (hubAway(e) && backs.current !== met) return nearGap.current()
        setFailed(after)
      }
    }
  }
  // The gap nearest to what he sees, no further than `within` px.
  const gapFrom = useRef((_: HTMLElement, __?: number): { after: string; distance: number; fromNewer: boolean } | undefined => undefined)
  gapFrom.current = (el, within = Infinity) => {
    if (paused() || landing.current || !el.clientHeight || !entry?.gaps?.length || dragging.current) return undefined
    const view = el.getBoundingClientRect()
    let nearest: { after: string; distance: number; fromNewer: boolean } | undefined
    for (const mark of el.querySelectorAll<HTMLElement>('[data-gap]')) {
      const after = mark.dataset.gap!
      if (after === failed || !entry.gaps.some((g) => g.after === after)) continue
      const r = mark.getBoundingClientRect()
      const distance = Math.max(0, r.top - view.bottom, view.top - r.bottom)
      if (distance <= within && (!nearest || distance < nearest.distance)) nearest = { after, distance, fromNewer: r.top + r.height / 2 < view.top + view.height / 2 }
    }
    return nearest
  }
  const nearGap = useRef(() => {})
  // Installing a distant window can move a gap through the viewport twice
  // before the destination lands. Resume prefetch on the next reader input.
  const landing = useRef(false)
  nearGap.current = () => {
    const el = scroller.current
    if (!el || !entry || entry.loading || anchor.current) return
    const nearest = gapFrom.current(el, reach(el))
    if (nearest) void fill(nearest.after, nearest.fromNewer)
  }
  // After the chat's own layout effects have put the reader in his place (the anchor is taken from
  // there): each time the messages change, a page lands or a retry is asked for.
  useEffect(() => nearGap.current(), [entry, failed, pausing])

  const input = (up: boolean, wheel = false) => {
    if (landing.current) {
      landing.current = false
      nearGap.current()
    }
    reveal()
    armed.current = up ? performance.now() + 650 : 0
    spare.current = up ? RESERVE_PAGES : 0
    rising.current = up
    // A wheel arms paging. Its first native scroll gives the reader the view
    // before any placeholder can move it. At the top there may be no scroll event.
    const el = scroller.current
    if (up && !dragging.current && el && (!wheel || el.scrollTop <= 0) && nearTop(el)) void older()
    if (up) ahead.current()
  }
  // He pressed for another place: his last move up asks for no older messages any more.
  const forget = () => { armed.current = spare.current = 0; wanted.current = rising.current = false }
  return {
    state,
    // A new destination or Back retires the previous reader's pending retry.
    // Keep compensating for rows and placeholders that land above the new
    // target, including an unread jump's page started outside this hook.
    supersede: (target?: HTMLElement) => {
      asked.current++
      forget()
      const el = scroller.current, page = store.data.messages[channel]
      if (!el || !page?.loading || !page.list.length || page.initialPending) return
      landing.current = true
      if (!target && anchor.current) return
      const held = capture(el, undefined, target)
      if (!held.rows.length) return
      anchor.current = held
      el.dataset.prepending = 'true'
    },
    landing: () => { landing.current = true; forget() },
    forget,
    // A gap whose page failed: its line offers to try again, which clears it, and it loads.
    failed, retry: () => { landing.current = false; stay(); setFailed(undefined) },
    older: () => older(false, true),
    // The pane is still being filled: no "Load earlier messages" yet.
    filling: filling && Boolean(entry?.hasMore),
    onWheel: (e: React.WheelEvent) => { if (e.deltaY) input(e.deltaY < 0, true) },
    onTouchStart: (e: React.TouchEvent) => { touchY.current = e.touches[0]?.clientY ?? 0 },
    onTouchMove: (e: React.TouchEvent) => {
      if (e.touches.length !== 1) return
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
      historyMoved(el)
      if (anchor.current) {
        anchor.current.scroll = el.scrollTop
        if (travellingList(el)) anchor.current.ran = entry?.list[0]?.id
      }
      // A long fling can come near the top well after its last touch: it is still his move up. (At the end the
      // offset also falls when the pane grows, with no move of his.)
      const up = el.scrollTop < top.current && !isEnd(el)
      top.current = el.scrollTop
      moved.current = performance.now()
      if (dragging.current) reveal()
      else if ((performance.now() < armed.current || (up && follow.handOn())) && nearTop(el)) void older()
      else reserve.current()
      nearGap.current()
      if (up) ahead.current()
    },
  }
}
