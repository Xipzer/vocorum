// What he reads in a chat, kept as messages and not as a pixel offset, and put back when the list changes round it.
// The chat and its history say what happened ("the pane changed", "a page is due", "it is in"); this works out where
// that leaves him, and follow.ts alone writes the list. It holds nothing at the newest message: that is follow.ts's.
import { fromEnd, listTop, picking, seenTop, SYSTEM_GLIDE, type Following } from './follow.ts'
import { travellingList } from './scroll-anchor.ts'
import { paneOf, placed } from './scroller.ts'
import { unfolding } from './unfold.ts'
import { fits } from './window-fits.ts'

const coarse = () => fits('(pointer: coarse)')

/** The line the view keeps: the message box's edge on a touch screen, as Discord's list keeps its foot; its top on a computer. */
const readingLine = (el: HTMLElement) => {
  const top = listTop(el)
  return coarse() ? top + paneOf(el) - 1 : top + 1
}

// `gap`: held for a page loading into the gap before this message, which can land above or below what is on screen.
// `ran`: the list has run to its top since (the status bar's tap), away from the rows he saw then.
// `above`: held for rows the chat has and draws only now, from when that number was this.
export type Held = { rows: Array<{ node: HTMLElement; y: number }>; scroll?: number; gap?: string; ran?: string; arrived?: true; count?: number; above?: number }

export const inView = (a: Held, el: HTMLElement) => {
  const view = el.getBoundingClientRect(), at = a.rows.find(({ node }) => el.contains(node))?.node.getBoundingClientRect()
  return !at || (at.bottom > view.top && at.top < view.bottom)
}

type Stood = { rows: Array<{ id: string; top: number }>; scroll: number; left: number; width: number; height: number }
type Across = { id: string; at: number; share: number | null; width: number }

export class ReadingPlace {
  // The message across the line, and how far into it the line falls: for a change of the pane's width.
  private across: Across | null = null
  // The rows round the line and where each stood: for a change of the list, or of the pane's height.
  private stood: Stood | null = null
  private pane = { height: 0, fromEnd: 0 }
  // The message he last pressed (a button, a menu, the row itself) is the one kept for a while after, not
  // the row at the line: what his press brings (words under a button, the answer drawn in) changes that
  // message, and it is the one his eyes are on (reviewer, batch552 D1). Till his own scroll, or 10 s.
  // `picks`: he picks messages, and it is kept as long as he does (turned).
  private press: { id: string; until: number; picks?: true } | null = null
  // An iPhone's or iPad's list takes no place from the page while a finger is on it, and the page hears of a finger only
  // after what it was doing: one that came down as older messages were drawn left him a whole page further up. So what goes
  // in above him has no room at first: the list's first box stands so much further up, and nothing he sees or holds moves.
  // It gets its room, and the list its place, in one small step once nothing moves the list (useMessageHistory.ts).
  lift = 0
  // Messages are among it, not only the outlines of those on their way.
  private pages = false
  /** Something of the chat has been on the screen: before that no finger can be on it. */
  seen = () => true
  private first?: HTMLElement
  private base = ''
  private lifts(el: HTMLElement, by: number) {
    this.lift += by
    if (!this.first) {
      this.first = el.firstElementChild as HTMLElement
      this.base = this.first.style.marginTop
    }
    this.first.style.marginTop = `${(parseFloat(this.base) || 0) - this.lift}px`
    for (const row of this.page?.rows ?? []) row.y -= by
    this.follow.laid(el)
    this.stand(el, this.atLine(el))
  }
  /** What went in above him gets its room: messages, or the outlines of those on their way. */
  give(el: HTMLElement) {
    const by = this.lift, page = this.pages
    if (!by) return
    this.letDown()
    for (const row of this.page?.rows ?? []) row.y += by
    this.follow.landed(el, by, page)
    this.stands(el)
    placed(el)
  }
  /** Nobody stands here any more. */
  letDown() {
    this.lift = 0
    this.pages = false
    if (this.first) this.first.style.marginTop = this.base
    this.first = undefined
  }
  /** The list did not take that place: the room is taken back, and he is where he was. */
  refused(el: HTMLElement) {
    const by = this.follow.refused(el)
    if (!by) return false
    this.pages = true
    this.lifts(el, by)
    placed(el)
    return true
  }
  // What changes moved under his hand (follow.moves), to put back when it has gone: checked again each
  // moment until then. Only for a view still his at rest then: a placement, a jump, the end, his finger or
  // a coast in the meantime (each takes the view as it is) lets the debt go.
  private owed = { px: 0, runs: 0 }
  private paying = 0
  /** The rows held while a page he comes to is on its way (useMessageHistory.ts). */
  page: Held | null = null
  private readonly follow: Following
  private readonly placing: (el: HTMLElement) => boolean
  private readonly off: (row: Element) => number

  /** `placing`: the chat is still putting him in a place, or is not being read. Nothing is put back meanwhile.
   *  `off`: how far from its place a row is drawn now, on its way there (rows-go.ts). */
  constructor(follow: Following, placing: (el: HTMLElement) => boolean, off: (row: Element) => number) {
    this.follow = follow
    this.placing = placing
    this.off = off
  }

  // Where the row stands, also while it is still drawn on its way there.
  private topOf(row: Element) { return row.getBoundingClientRect().top - this.off(row) }
  /** The row (`m-<id>`) across the line. */
  get reading() { return this.across?.id }
  /** The rows he is kept at, the first of them first. */
  get kept() { return this.stood?.rows.map((row) => row.id) ?? [] }

  /** Another chat: what this one still owed is let go. */
  forget() {
    window.clearTimeout(this.paying)
    this.paying = 0
    this.owed = { px: 0, runs: 0 }
  }

  /** He stands here now. */
  note(el: HTMLElement) {
    this.mark(el)
    this.sized(el)
  }
  /** What he pressed has opened or closed (unfold.ts): the list stands where it did, and he stands here now. The pane can
   *  have changed in the same step, and nothing tells of that while the way is shown: a touch screen's foot is kept. */
  folded(el: HTMLElement) {
    const by = this.pane.height - paneOf(el)
    if (by && this.pane.height && el.clientHeight && coarse() && this.follow.state === 'free' && !this.follow.reading(el)) {
      this.follow.scroll(el, el.scrollTop + by)
      this.follow.settle(el, 'free')
    }
    this.note(el)
  }
  /** The whole list has gone into another state (he picks messages), or comes back from it: on a touch screen its rows are
   *  taller at once, and its foot can be. What he pressed for it stays where it stood, else its end, else what he reads; it is
   *  kept till he is done, so that the list then stands as it did before. */
  turned(el: HTMLElement, into: boolean) {
    const { follow } = this, end = follow.state === 'end' && !(into && this.press)
    // Asked of this list alone: a thread beside its channel shows the same message.
    const rowOf = ({ id }: { id: string }) => el.querySelector(`#${CSS.escape(id)}`)
    const held = end ? undefined : this.stood?.rows.find(rowOf)
    if (held) follow.scroll(el, el.scrollTop + this.topOf(rowOf(held)!) - listTop(el) - held.top)
    else if (end) follow.scroll(el, el.scrollHeight)
    this.press = into && held ? { id: held.id, until: Infinity, picks: true } : null
    // What is still to come above him is measured from here.
    for (const row of this.page?.rows ?? []) row.y = this.topOf(row.node) + el.scrollTop - listTop(el)
    follow.settle(el)
    this.note(el)
  }
  sized(el: HTMLElement) {
    this.pane = { height: paneOf(el), fromEnd: fromEnd(el) }
  }
  pressed(el: HTMLElement, id: string | undefined) {
    if (this.press?.picks) return
    this.press = id ? { id, until: performance.now() + 10_000 } : null
    if (id) this.stand(el, this.atLine(el))
  }

  /** The list or its pane has changed. True: the view is his to keep here, put back or not to be touched now.
   *  `list`: also by what changed in the list, not in the pane alone. So too on the scroll its own move is told by: that
   *  comes after the next change of a row on its way, which was taken for his place. */
  changed(el: HTMLElement, list = true) {
    const was = this.stood, echo = this.echo
    if (!list) this.echo = false
    return this.rewrapped(el) || this.resized(el, was) || ((list || (echo && was !== null && !this.scrolled(el, was))) && this.steadied(el, was))
  }
  // A move of its own that no scroll event has told of yet.
  private echo = false
  // How far the list has been scrolled since it stood there. One that got shorter than that is fitted to its new end by the
  // browser: nobody's scroll. It can be taller again by now: WebKit lays some new parts out in two steps, and fits the list
  // to the first. Then nothing has told of a scroll, and it stood no further from its end than a row can be short.
  private scrolled(el: HTMLElement, was: Stood) {
    const by = el.scrollTop - was.scroll
    const fitted = by < 0 && !this.follow.handOn() && ((was.scroll > el.scrollHeight - el.clientHeight && fromEnd(el) <= 1) ||
      (this.follow.at === was.scroll && was.left < paneOf(el)))
    return fitted ? 0 : by
  }

  // The first message whose foot is past the line: the one across it, or else the next.
  private past(rows: HTMLCollectionOf<Element>, line: number) {
    let lo = 0, hi = rows.length
    while (lo < hi) {
      const mid = (lo + hi) >> 1
      if (rows[mid]!.getBoundingClientRect().bottom > line) hi = mid
      else lo = mid + 1
    }
    return lo
  }
  private atLine(el: HTMLElement) {
    const rows = el.getElementsByClassName('message'), line = readingLine(el)
    return { rows, line, lo: this.past(rows, line) }
  }
  private mark(el: HTMLElement) {
    const found = this.atLine(el), { rows, line, lo } = found
    let row: Element | undefined
    for (let i = lo; i < rows.length && !row; i++) if (rows[i]!.id.startsWith('m-')) row = rows[i]
    const at = row ? this.topOf(row) - line : 0, height = row?.getBoundingClientRect().height
    this.across = row ? { id: row.id, at, share: at <= 0 && height ? -at / height : null, width: el.clientWidth } : null
    this.stand(el, found)
  }
  private stand(el: HTMLElement, { rows, line, lo }: ReturnType<ReadingPlace['atLine']>) {
    if (unfolding(el)) return
    const view = listTop(el)
    // Only messages in view: one past the line (a loading gap's outline across it, the next message
    // under it) moves with what lands above it, and keeping it would carry the view along.
    // Nor one under the outline of messages still to come (a gap in view): it moves down by all of them
    // when they land (the rows held for a page are what is on screen then); what is above the outline stays.
    let bottom = view + paneOf(el), outline = false
    for (const gap of el.querySelectorAll<HTMLElement>('.history-gap')) {
      const box = gap.getBoundingClientRect()
      if (box.bottom > view && box.top < bottom) { bottom = box.top; outline = true; break }
    }
    const held: Stood['rows'] = []
    for (const i of [lo, lo - 1, lo + 1, lo - 2]) {
      const row = rows[i], box = row?.getBoundingClientRect()
      if (row?.id.startsWith('m-') && box!.top < Math.min(line, bottom) && box!.bottom > view && (!outline || box!.bottom <= bottom + 1)) held.push({ id: row.id, top: box!.top - view - this.off(row) })
    }
    if (this.press?.picks) held.unshift(...this.nearest(el, this.press, view, bottom))
    else if (this.press && (this.follow.reading(el) || performance.now() > this.press.until)) this.press = null
    else if (this.press) {
      const row = el.querySelector(`#${CSS.escape(this.press.id)}`), box = row?.getBoundingClientRect()
      if (row && box!.bottom > view && box!.top < bottom) held.unshift({ id: row.id, top: box!.top - view - this.off(row) })
    }
    this.stood = { rows: held, scroll: el.scrollTop, left: fromEnd(el), width: el.clientWidth, height: paneOf(el) }
  }

  // All he sees, the pressed one first and then the nearest to it: it can be among those he deletes, and the next is kept.
  private nearest(el: HTMLElement, press: { id: string }, view: number, bottom: number) {
    press.id = [press.id, ...this.kept].find((id) => el.querySelector(`#${CSS.escape(id)}`)) ?? press.id
    const rows = el.getElementsByClassName('message'), seen: Stood['rows'] = []
    for (let i = this.past(rows, view); i < rows.length && rows[i]!.getBoundingClientRect().top < bottom; i++) if (rows[i]!.id.startsWith('m-')) seen.push({ id: rows[i]!.id, top: this.topOf(rows[i]!) - view })
    const at = seen.findIndex(({ id }) => id === press.id)
    return at < 0 ? [] : seen.map((row, i) => ({ row, far: Math.abs(i - at) })).sort((a, b) => a.far - b.far).map(({ row }) => row)
  }

  // Every write of this file but a new width's. The next comparison can come in the same commit: it starts from
  // here, even before the browser reports the scroll.
  private move(el: HTMLElement, by: number, settle = false, landed = false) {
    // What went in above him and has no room yet takes it up first: the list itself can have no way to go.
    if (this.lift) {
      const took = Math.max(by, -this.lift)
      this.lifts(el, took)
      by -= took
    }
    if (!by) this.follow.laid(el)
    else if (landed) this.follow.landed(el, by)
    else this.follow.scroll(el, el.scrollTop + by)
    // Put back where he reads, even if that is now the end: it is not his arrival at the end.
    if (settle) this.follow.settle(el, 'free')
    this.stands(el)
  }
  private stands(el: HTMLElement) {
    this.echo = true
    this.stand(el, this.atLine(el))
  }

  // A change of the pane's width (a phone turned, a window or a panel resized) wraps every message
  // anew, so no pixel offset finds the reader again: not the top's (WebKit has no scroll anchoring),
  // nor the touch screen's distance from the end (which sent him somewhere else after a turn). What
  // he reads is kept by message: the one across the line, and how far into it the line fell, as a share of its
  // height (rewrapped, a message is as tall as its new lines; one wholly past the line keeps its distance
  // from it in px). A pane drawn at no width (a layout on its way between phone and columns) has nothing in
  // view: nothing is read or moved until it has a width again, so the reader is not taken to the end on the way.
  private rewrapped(el: HTMLElement) {
    if (!el.clientWidth || !el.clientHeight) return true
    const was = this.across
    let put = false
    const picks = picking(el) && typeof this.follow.state !== 'object'
    if (was && was.width !== el.clientWidth && (picks || this.follow.state === 'free') && !this.follow.reading(el, true)) {
      const held = this.stood?.rows[0], pick = held && this.press?.picks && held.id === this.press.id ? el.querySelector(`#${CSS.escape(held.id)}`) : null
      const row = el.ownerDocument.getElementById(was.id)
      if (picks && this.follow.atEnd(this.pane.fromEnd)) {
        // Nothing follows the end as he picks (follow.reading): it is kept here.
        this.follow.scroll(el, el.scrollHeight)
        this.follow.settle(el)
        put = true
      } else if (this.follow.state === 'free' && (pick || (row && el.contains(row)))) {
        // What he picked stays in sight, as far down the view as it was. (By the line of a computer it went out at the foot.)
        this.follow.scroll(el, el.scrollTop + (pick ? this.topOf(pick) - listTop(el) - held!.top * paneOf(el) / this.stood!.height
          : this.topOf(row!) - readingLine(el) - (was.share === null ? was.at : -was.share * row!.getBoundingClientRect().height)))
        this.follow.settle(el, 'free')
        put = true
      }
    }
    this.mark(el)
    return put
  }

  // The pane's height changed (the keyboard or the + sheet came or went, the box grew): what he was
  // reading stays in view, as on Discord. At the end it stays at the end; scrolled up, the same
  // message stays as far above the message box as it was. WebKit has no scroll anchoring, and
  // can report the change as a scroll up before the pane's new size is observed: that is not him
  // leaving the end. A computer's window keeps its top, as before; only a touch screen keeps the bottom.
  private resized(el: HTMLElement, note: Stood | null) {
    const was = this.pane
    if (!was.height || paneOf(el) === was.height || typeof this.follow.state === 'object') return false
    if (this.follow.reading(el, true)) return true
    // He writes in a message, and the keyboard's own move has put the list right for that (keyboard.ts). What he pressed for it
    // may have grown under his finger, with the list short of its end since: sent there now, the field would go off the top.
    const field = el.contains(document.activeElement) && document.activeElement!.matches('textarea, input, [contenteditable="true"]') ? document.activeElement! : null
    if (field && field.getBoundingClientRect().top - fromEnd(el) < el.getBoundingClientRect().top) this.follow.settle(el)
    else if (this.follow.state === 'end' || this.follow.atEnd(was.fromEnd)) {
      this.follow.scroll(el, el.scrollHeight)
      // (What is coming in there comes in all the same.)
      if (this.follow.state !== 'end') this.follow.settle(el, 'end')
    } else if (this.follow.traded === el.scrollTop) this.follow.settle(el)
    else if (coarse()) {
      // By the message he reads, not by what is under it: an answer can land there in the same frame.
      const held = note?.width === el.clientWidth && note.height === was.height ? note.rows.find(({ id }) => el.querySelector(`#${CSS.escape(id)}`)) : undefined
      const row = held && el.querySelector(`#${CSS.escape(held.id)}`)
      this.move(el, held && row
        ? row.getBoundingClientRect().top - this.off(row) - el.getBoundingClientRect().top - held.top - (paneOf(el) - was.height)
        : fromEnd(el) - was.fromEnd)
    } else return false
    this.sized(el)
    return true
  }

  // Rows that change height above what he reads (a message edited, an embed or a picture that comes
  // late, a row removed, rows read again from the hub) must not move it. Chromium anchors scrolling
  // by itself, by the top of the view; WebKit, so an iPhone and the Mac app, does not, and a reader
  // who had scrolled up was moved by the difference. So the list does it, by the line the view keeps:
  // the message across that line is put back where it stood, by its top; with that message gone, its
  // neighbour. What changes past the line moves what is past it, as before. On a touch screen this hold
  // alone keeps the view (the browser's own anchoring is off there, 53-...css, so Chromium and WebKit
  // keep the same line). Only a view of his own, at rest, in a pane of the same size: at the end the end
  // is kept (follow.keep), a hand on the list or a coast is his (a write of the offset during a coast
  // loses to it on iOS; the change then shows in the motion and is not put back after it), a page landing
  // above has rows of its own held (page), a pane that changed keeps its foot (resized) or its lines
  // (rewrapped). On a computer's Chromium the browser's own anchoring does it, by the top: left to it.
  /** Returns true when it moved the view to put his message back. */
  steadied(el: HTMLElement, was = this.stood) {
    const { follow } = this
    if (!was || unfolding(el) || was.width !== el.clientWidth || was.height !== paneOf(el) || follow.state !== 'free' || el.dataset['prepending']) return false
    // A scroll since the note is his or the list's, and nothing is put back over it; but under his hand
    // (a trackpad sends a scroll every frame) a change can land in the same frame as his scroll: what
    // moved beyond his scroll is the change's (reviewer 1d, M1).
    const scrolled = this.scrolled(el, was)
    if ((scrolled && !follow.handOn()) || (CSS.supports('overflow-anchor', 'auto') && !coarse())) return false
    // At the very top (he went there, or the status bar's tap took him) the top is what he keeps, as
    // anywhere else a list is at its start: what grows in view runs on below it (reviewer, batch552 R1, R2).
    if (was.scroll <= 0) return false
    if (follow.holding(el) || this.placing(el)) return false
    const view = listTop(el)
    for (const held of was.rows) {
      const row = el.ownerDocument.getElementById(held.id)
      if (!row || !el.contains(row)) continue
      const shift = row.getBoundingClientRect().top - this.off(row) - view - held.top + scrolled
      if (Math.abs(shift) < 1) {
        // Less than a pixel at a time is still a way.
        if (!scrolled) this.stood = was
        return false
      }
      // His wheel, trackpad or key within the moment: no write now (on iOS it would end his glide). What
      // the change moved is owed, and put back once his hand has gone (reviewer 1d, M1).
      if (follow.moves) {
        this.owed = { px: (this.owed.runs === follow.runs ? this.owed.px : 0) + shift, runs: follow.runs }
        this.payLater(el)
        this.stand(el, this.atLine(el))
        return false
      }
      this.back(el, shift, true)
      // Some engines scroll by whole pixels: what is left over is put right at the next step, and does not add up on a way.
      for (const row of this.stood?.rows ?? []) {
        const { top = Infinity } = was.rows.find(({ id }) => id === row.id) ?? {}
        if (Math.abs(row.top - top) < 1) row.top = top
      }
      return true
    }
    return false
  }
  private payLater(el: HTMLElement) {
    this.paying ||= window.setTimeout(() => { this.paying = 0; this.pay(el) }, 120)
  }
  private pay(el: HTMLElement) {
    if (!this.owed.px) return
    if (this.follow.moves && !this.follow.holding(el)) return this.payLater(el)
    const debt = this.takeShift(el)
    if (!el.dataset['prepending']) this.back(el, debt, true)
  }
  // A wheel can cross the paging threshold after a row has grown.
  // Either history takes the measured change or the timer does, once.
  takeShift(el: HTMLElement) {
    const { px: debt, runs } = this.owed, { follow } = this
    this.owed = { px: 0, runs }
    return Math.abs(debt) < 1 || runs !== follow.runs || !el.isConnected || follow.state !== 'free' || follow.holding(el) || this.placing(el) ? 0 : debt
  }

  /** The rows he sees, to hold through a page. The first row after a page boundary can gain a date or lose its
   *  header: a whole row beyond it is preferred. Its neighbours are kept at their own content offsets in case
   *  that message disappears while the request is in flight. */
  rows(el: HTMLElement, boundary?: string, target?: HTMLElement): Held {
    const top = seenTop(el)
    const nodes = [...el.querySelectorAll<HTMLElement>('[id^="m-"]')]
    const whole = boundary ? nodes.find(n => n.id !== `m-${boundary}` && n.getBoundingClientRect().top >= top) : undefined
    const row = target ?? whole ?? nodes.find(n => n.getBoundingClientRect().bottom > top)
    if (!row) return { rows: [] }
    const index = nodes.indexOf(row)
    const nearby = index < 0 ? [row] : nodes.slice(index, index + 3)
    if (nearby.length === 1 && index > 0) nearby.push(nodes[index - 1]!)
    const offset = el.scrollTop - listTop(el)
    return { rows: nearby.map(node => ({ node, y: this.topOf(node) + offset })) }
  }
  /** A page is on its way: these rows stay where they are as it lands, and the browser's own anchoring is off. */
  pageDue(el: HTMLElement, held: Held) {
    this.page = held
    el.dataset['prepending'] = 'true'
  }
  /** It is in, or is not coming. */
  pageIn(el: HTMLElement) {
    this.page = null
    delete el.dataset['prepending']
  }

  // Offset changes above the reader even at the end, both when the taller
  // skeleton appears and when the page lands. Under a finger keep() yields
  // instead of following new content. A prepend must not look like a move
  // away from the end, or swallow the reader's own scroll during the load.
  put(a: Held, el: HTMLElement, loading: boolean, adjust: boolean) {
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
      const y = this.topOf(held.node) + offset
      delta ??= y - held.y
      held.y = y
    }
    // Removing the placeholder can clamp scrollTop inside this commit, in WebKit even when
    // the page that replaces it ends up taller. Correct from the offset before the commit.
    const lost = Math.max(0, (a.scroll ?? 0) - el.scrollTop)
    // On a way of its own no finger is on the list: that goes on over what comes in, to the very top too.
    if (delta && SYSTEM_GLIDE && this.seen() && typeof this.follow.state !== 'object' && !travellingList(el) && this.lift + delta >= 0) {
      this.pages ||= !loading
      this.lifts(el, delta)
      if (lost) this.follow.scroll(el, el.scrollTop + lost)
    } else if (delta && adjust) {
      const { lift } = this
      this.letDown()
      for (const row of a.rows) row.y += lift
      this.move(el, delta + lift + lost, false, !loading)
    }
    if (loading) a.scroll = el.scrollTop
  }
  /** What he reads has been moved by so much, by what changed above it: so have the rows held for a page. */
  back(el: HTMLElement, by: number, settle = false) {
    if (!by) return
    for (const row of this.page?.rows ?? []) row.y += by
    this.move(el, by, settle)
  }
}
