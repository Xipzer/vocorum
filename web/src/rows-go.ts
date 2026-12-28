// Something in a chat gets taller or shorter, wherever in it that is: a first reaction, a card he folds, an answer in a
// message further up, a picture that comes late. The list is laid out at once and its place kept as ever (follow.ts); what
// he sees then goes from where it stood to where it stands, each row by its own way, and in the row that changed what
// stands under the change. Its new room opens as they go. At the end of the chat the last rows' own way is follow.ts's
// (rise), in `translate`: here is only how the others move against them, in `transform`, so the two add up.
import { TAP_GLIDE } from './text.ts'
import { begin, FREE, reducedMotion, stillToGo, type Pace } from './motion.ts'
import { onPlaced } from './scroller.ts'
import { unfolding, unseen, whole } from './unfold.ts'

type Part = { y: number; h: number }
type Inside = { h: number; w: number; parts: Map<Element, Part> }
type Note = { rows: Array<{ row: HTMLElement; y: number; h: number }>; tall: number; scroll: number; width: number; height: number }
/** `by`: how far off its place it starts; `opens`: how much of its foot is still covered then. `seen`: how far it is to be seen,
 *  what comes only once others have gone from there. `row`: a row's own; else that of a part in one. */
type Move = { el: Element; by: number; opens: number; seen?: number | undefined; row?: true | undefined }
/** `ends`: what takes off all that was put on for them. */
type Way = { moves: Move[]; runs: Animation[]; ends: () => void }

// What is inside the rows is read as they come, and once the chat has been still for this long.
const STILL = 200
// Their pieces have a way of their own (slides.ts), the lines of a thought too (Chat.tsx, LiveText).
const OWN = '.reactions, .step-text.live'

export class RowsGo {
  private note?: Note
  private inside = new WeakMap<Element, Inside>()
  private running?: Way
  private timer = 0
  // What is on a way of its own to another height, and how tall it was when last seen.
  private growing = new Map<HTMLElement, number>()
  // By how much all of it has grown since the rows were noted; undefined: nothing did.
  private more?: number

  private offPlaced: () => void

  constructor(private pane: HTMLElement, private rows: HTMLElement) {
    this.offPlaced = onPlaced((list) => { if (list === pane) this.stands() })
  }

  /** How tall the rows are together, as last seen. */
  get tall() {
    return this.note?.tall
  }
  /** Everything stands where it is now: from here the next change is measured. */
  stands() {
    const { pane, rows } = this, top = pane.scrollTop - pane.clientHeight / 2, end = pane.scrollTop + pane.clientHeight * 1.5
    const all = rows.children, seen: Note['rows'] = []
    let lo = 0, hi = all.length
    while (lo < hi) {
      const mid = (lo + hi) >> 1
      if ((all[mid] as HTMLElement).offsetTop + (all[mid] as HTMLElement).offsetHeight > top) hi = mid
      else lo = mid + 1
    }
    for (let i = lo; i < all.length; i++) {
      const row = all[i] as HTMLElement, y = row.offsetTop
      if (y > end) break
      seen.push({ row, y, h: row.offsetHeight })
    }
    const known = this.note && [...this.note.rows.map(({ row }) => row), ...this.running?.moves.map(({ el }) => el) ?? []]
    this.note = { rows: seen, tall: rows.offsetHeight, scroll: pane.scrollTop, width: pane.clientWidth, height: pane.clientHeight }
    // One that has only just come can change before the chat has been still: a file, as its words come.
    if (known) this.reads(seen.filter(({ row }) => !known.includes(row)))
    for (const part of this.growing.keys()) {
      const row = seen.find((one) => one.row.contains(part))?.row, inside = row && this.inside.get(row), more = inside ? row.offsetHeight - inside.h : 0
      // What goes with the part besides its height: its margin, a piece of a pixel.
      if (inside && more && Math.abs(more) <= 2) this.shift(inside, part, more)
    }
    this.later()
  }
  /** He has scrolled, or the list was sent somewhere. Not where it was put for a change that is still to be seen to: a
   *  frame tells of the scroll first, and then of the sizes. */
  scrolled() {
    if (this.note?.tall === this.rows.offsetHeight) this.note.scroll = this.pane.scrollTop
    this.later()
  }
  private later() {
    window.clearTimeout(this.timer)
    this.timer = window.setTimeout(() => {
      if (this.away) return
      if (this.running || unfolding(this.pane)) return this.later()
      // Something else has changed since, and is still to be seen to.
      if (this.note && this.note.rows.some(({ row, h }) => row.isConnected && row.offsetHeight !== h)) return
      this.stands()
      window.clearTimeout(this.timer)
      this.reads(this.note!.rows)
    }, STILL)
  }
  private get away() {
    return document.hidden || !this.pane.clientWidth || Boolean(this.pane.closest('[aria-hidden="true"], [data-covered]'))
  }
  // Those of them he has before him.
  private reads(rows: Note['rows']) {
    if (this.away) return
    const from = this.pane.scrollTop, to = from + this.pane.clientHeight
    for (const { row, y, h } of rows) if (y < to && y + h > from) this.look(row)
  }
  // Where everything in the row stands, from its top.
  private look(row: HTMLElement) {
    const known = this.inside.get(row), h = row.offsetHeight, w = row.offsetWidth
    // As high as before, and yet of other parts: a job's card made anew as the hub tells of the job.
    if (known && known.h === h && known.w === w && [...known.parts.keys()].every((el) => row.contains(el))) return
    const top = row.getBoundingClientRect().top, parts = new Map<Element, Part>()
    for (const el of row.querySelectorAll(':not(svg *)')) {
      const box = el.getBoundingClientRect()
      parts.set(el, { y: box.top - top, h: box.height })
    }
    this.inside.set(row, { h, w, parts })
  }
  /** How far from its place the row that holds `el` is drawn now. */
  off(el: Element) {
    const way = this.running?.moves.find((m) => m.row && m.el.contains(el))
    return way ? drawnAt(way.el) : 0
  }
  // His finger is down: what is under it stays there, and goes on as he lifts.
  hold(down: boolean) {
    this.running?.runs.forEach((run) => (down ? run.pause() : run.play()))
  }
  stop() {
    const was = this.running
    this.running = undefined
    was?.runs.forEach((run) => run.cancel())
    was?.ends()
    delete this.rows.dataset['goes']
  }
  gone() {
    window.clearTimeout(this.timer)
    this.offPlaced()
    this.stop()
  }

  /** These parts are on their way to another height by themselves (`from`: where one of them set out), and what stands under
   *  them goes with that, frame by frame: it is no change to be shown here. False: that cannot be told from the rest. */
  grows(parts: HTMLElement[], from: (part: HTMLElement) => number | undefined) {
    const were = this.growing
    this.growing = new Map(parts.map((part) => [part, part.offsetHeight]))
    for (const part of parts) if (!were.has(part)) {
      const height = from(part)
      if (height === undefined) return false
      were.set(part, height)
    }
    this.more = were.size ? 0 : undefined
    // One that has gone out of the list on its last frame had nothing left to give, or that is a change like any other.
    for (const [part, height] of were) if (part.isConnected) this.grew(part, part.offsetHeight - height)
    return true
  }
  private grew(part: HTMLElement, by: number) {
    const { note } = this, at = note?.rows.findIndex(({ row }) => row.contains(part)) ?? -1
    if (!note || !by) return
    note.tall += by
    this.more = (this.more ?? 0) + by
    // Above all that is noted: the rows all go with it.
    if (at < 0) {
      if (note.rows[0] && part.compareDocumentPosition(note.rows[0].row) & Node.DOCUMENT_POSITION_FOLLOWING) for (const row of note.rows) row.y += by
      return
    }
    note.rows[at]!.h += by
    for (const row of note.rows.slice(at + 1)) row.y += by
    const inside = this.inside.get(note.rows[at]!.row)
    if (inside) this.shift(inside, part, by)
  }
  private shift(inside: Inside, part: HTMLElement, by: number) {
    inside.h += by
    for (const [el, was] of inside.parts) {
      if (el.contains(part)) was.h += by
      else if (part.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING && !part.contains(el)) was.y += by
    }
  }

  /** The list has just been laid out anew and stands at its place. `rose`: how far its last rows go up by a way of their
   *  own (rise), kept at the end; null: he is not at the end, and the way is what the screen shows. `turned`: all of it went
   *  into another state, its foot too (reading-place.ts): the way is what the screen shows, wherever he is. `pace`: the last
   *  rows' own. */
  go(rose: number | null, { turned = false, pace }: { turned?: boolean; pace?: Pace | undefined } = {}) {
    const was = this.note, { pane } = this
    if (!was || was.width !== pane.clientWidth || (rose === null && !turned && was.height !== pane.clientHeight)) return this.stands()
    // Two heights rounded to a pixel each.
    const least = this.more === undefined ? 1 : 2
    const kept = was.rows.filter(({ row }) => row.isConnected && row.parentElement === this.rows)
    const last = kept.at(-1)
    if (!last || reducedMotion() || document.visibilityState !== 'visible') return this.stands()
    let base = rose === null ? was.scroll - pane.scrollTop : last.y - last.row.offsetTop
    // Above his place, what grows by itself has the list placed anew for it in each frame: nothing on the screen moved by that.
    if (rose === null && this.more) {
      const off = (by: number) => kept.reduce((sum, { row, y }) => sum + (y + row.offsetHeight > was.scroll && y < was.scroll + was.height ? Math.abs(y - row.offsetTop - by) : 0), 0)
      if (off(base + this.more) < off(base)) base += this.more
    }
    const ways = new Map<HTMLElement, number>()
    for (const { row, y } of kept) ways.set(row, y - row.offsetTop - base)
    const grown = kept.filter(({ row, h }) => Math.abs(row.offsetHeight - h) >= least && (row !== last.row || rose === null || Math.abs(row.offsetHeight - h - rose) < 2 || row.offsetHeight < h))
    const before = this.running
    if (!grown.length && ![...ways.values()].some((way) => Math.abs(way) >= least)) return this.stands()
    // On its way already: from where it is now, all of them by one clock (motion.ts, goesOn).
    const run = before?.runs.find((one) => one.effect), { left, now } = run ? stillToGo(run) : { left: 0, now: null }
    const drawn = new Map(before?.moves.map((m): [Element, Move] =>
      [m.el, { ...m, by: m.by * left, opens: m.opens * left, seen: m.seen === undefined ? m.seen : Math.max(m.seen, 1 - left / (1 - FREE)) }]))
    this.stop()
    const most = pane.clientHeight, from = pane.scrollTop - most, to = pane.scrollTop + 2 * most
    const clock = { ...(pace ?? { duration: TAP_GLIDE.ms, easing: left ? 'ease-out' : 'ease-in-out', began: left ? now : null }), fill: 'backwards' as const }
    const tall = new Map(grown.map(({ row, h }) => [row, row.offsetHeight - h]))
    // All of it is read before anything is moved.
    const moves: Move[] = []
    const wayOf = (row: HTMLElement) => ways.get(row)! + (drawn.get(row)?.by ?? 0), after = new Map(kept.map(({ row }, i) => [row, kept[i + 1]?.row]))
    let lead = wayOf(kept[0]!.row)
    for (let row = this.rows.firstElementChild; row; row = row.nextElementSibling) {
      if (!(row instanceof HTMLElement)) continue
      const more = tall.get(row) ?? 0, y = row.offsetTop, way = ways.has(row) ? wayOf(row) : lead
      // One that has just come goes with what stands above it; where that is out of sight, with what comes after: an older
      // page comes in under the list's head, which it sends far up.
      if (ways.has(row)) {
        const on = y + row.offsetHeight <= pane.scrollTop ? after.get(row) : undefined
        lead = on ? wayOf(on) : way
      }
      if (y + row.offsetHeight < from) continue
      if (y > to) break
      moves.push({ el: row, by: Math.max(-most, Math.min(way, most)), opens: Math.max(more + (drawn.get(row)?.opens ?? 0), 0), row: true })
      if (more) this.within(row, more, moves)
    }
    // So do the parts of a row, whether it has changed again or not.
    for (const part of drawn.values()) {
      if (part.row || !part.el.isConnected) continue
      const known = moves.find((m) => m.el === part.el)
      if (known) {
        known.by += part.by
        known.opens += part.opens
        known.seen ??= part.seen
      } else moves.push(part)
    }
    this.stands()
    const sets = new Map<Element, number>(), set = (el: Element, by: number) => sets.set(el, (sets.get(el) ?? 0) + by), covered: Cut[] = []
    for (const { el, by, opens } of moves) {
      const cut = opens >= 0.5 && parted(el) && cutOf(el as HTMLElement, opens)
      set(el, cut ? by - opens : by)
      if (!cut) continue
      for (const part of cut.parts) set(part, opens)
      covered.push(cut)
    }
    const runs: Animation[] = [], go = (el: Element, by: number, more?: KeyframeAnimationOptions) => runs.push(el.animate([{ transform: `translateY(${by}px)` }, { transform: 'translateY(0)' }], { ...clock, ...more }))
    for (const [el, by] of sets) {
      if (Math.abs(by) < 0.5) sets.delete(el)
      else go(el, by)
    }
    if (!runs.length) return
    for (const { el, opens, ground, drawn } of covered) {
      el.dataset['cut'] = ground ? 'ground' : ''
      if (ground) {
        el.append(ground)
        go(ground, opens)
      }
      for (const pseudoElement of drawn) go(el, opens, { pseudoElement })
    }
    for (const { el, seen } of moves) if (seen !== undefined) runs.push(el.animate([{ opacity: seen }, { opacity: seen, offset: FREE }, {}], clock))
    begin(runs, clock.began)
    // A row drawn past the list's end would make the list longer.
    this.rows.dataset['goes'] = ''
    const next = this.running = { moves, runs, ends: () => {
      for (const { el, ground } of covered) {
        delete el.dataset['cut']
        ground?.remove()
      }
    } }
    void Promise.allSettled(runs.map((run) => run.finished)).then(() => { if (this.running === next) this.stop() })
  }
  // In the row that changed: what stands under the change comes from where it was, and what is new among it is uncovered.
  private within(row: HTMLElement, more: number, moves: Move[]) {
    const known = this.inside.get(row)
    this.inside.delete(row)
    if (!known || known.w !== row.offsetWidth || Math.abs(known.h + more - row.offsetHeight) >= 1) return
    const top = row.getBoundingClientRect().top
    // `led`: how far what holds them is drawn off its place already.
    const walk = (el: Element, led: number) => {
      for (const part of el.children) {
        if (part.matches('svg *')) continue
        const box = part.getBoundingClientRect(), was = known.parts.get(part), y = box.top - top
        if (!was?.h) {
          if (more > 0 && box.height && y + box.height < row.offsetHeight - 8 && !/absolute|fixed/.test(getComputedStyle(part).position)) moves.push({ el: part, by: 0, ...(parted(part) && whole(part)[0] === part && !groundOf(part) ? { opens: Math.min(box.height, more) } : { opens: 0, seen: 0 }) })
          continue
        }
        const by = was.y - y, opens = Math.abs(was.h - box.height) >= 1 && part.childElementCount > 0 && !part.matches(OWN), pieces = whole(part)
        const goes = Math.abs(by - led) >= 1 && (!opens || pieces[0] === part)
        if (goes) for (const piece of pieces) moves.push({ el: piece, by: by - led, opens: 0 })
        if (opens) walk(part, goes ? by : led)
      }
    }
    walk(row, 0)
    // It may change again before the chat has been still.
    this.look(row)
  }
}
// As it is drawn, which is what the rows are measured by: in WebKit its clock is ahead of that, most as it ends.
const drawnAt = (el: Element) => new DOMMatrix(getComputedStyle(el).transform).m42

/** Whether all he sees of it is of parts that can be moved in it: words by themselves cannot, nor what stands in line with them. */
const parted = (el: Element): boolean => [...el.childNodes].every((n) => n instanceof Text ? !n.data.trim() : !(n instanceof Element) || (!/^(inline|contents)$/.test(getComputedStyle(n).display) && (whole(n)[0] === n || parted(n))))
/** What it draws itself under all that is in it. */
function groundOf(el: Element) {
  const { backgroundColor, backgroundImage, boxShadow } = getComputedStyle(el)
  return unseen(backgroundColor) && backgroundImage === 'none' && boxShadow === 'none' ? undefined : { backgroundColor, backgroundImage, boxShadow }
}
/** What is covered at its foot by `opens`: it is cut there (05-messages.css) by going with what stands below it, and all that is
 *  in it as far against that (unfold.ts, between). So does its ground, for that long a part of its own, and what it draws itself. */
type Cut = { el: HTMLElement; opens: number; parts: Element[]; ground?: HTMLElement | undefined; drawn: string[] }
function cutOf(el: HTMLElement, opens: number): Cut {
  const its = groundOf(el), ground = its && document.createElement('i')
  if (ground) {
    ground.className = 'moving-ground'
    Object.assign(ground.style, its)
  }
  return { el, opens, ground, parts: [...el.children].flatMap(whole), drawn: ['::before', '::after'].filter((of) => getComputedStyle(el, of).content !== 'none') }
}
