// Something in a chat gets taller or shorter, wherever in it that is: a first reaction, a card he folds, an answer in a
// message further up, a picture that comes late. The list is laid out at once and its place kept as ever (follow.ts); what
// he sees then goes from where it stood to where it stands, each row by its own way, and in the row that changed what
// stands under the change. Its new room opens as they go. At the end of the chat the last rows' own way is follow.ts's
// (rise), in `translate`: here is only how the others move against them, in `transform`, so the two add up.
import { TAP_GLIDE } from './text.ts'
import { reducedMotion } from './motion.ts'
import { unfolding, whole } from './unfold.ts'

type Part = { y: number; h: number }
type Inside = { h: number; w: number; parts: Map<Element, Part> }
type Note = { rows: Array<{ row: HTMLElement; y: number; h: number }>; tall: number; scroll: number; width: number; height: number }
/** `by`: how far off its place it starts; `opens`: how much of its foot is still covered then. */
type Move = { el: Element; by: number; opens: number; row?: true }
/** `row`: a row's own; else that of a part in one. */
type Way = { el: Element; run: Animation; row?: true }

// What is inside the rows is read once the chat has been still for this long.
const STILL = 200
// Its pieces have a way of their own (slides.ts).
const OWN = '.reactions'
// The hover's bar of buttons hangs over its row's top and sides: only the foot is cut.
const cut = (foot: number) => `inset(-60px -60px ${foot}px -60px)`

export class RowsGo {
  private note?: Note
  private inside = new WeakMap<Element, Inside>()
  private running?: { ways: Way[]; runs: Animation[] }
  private timer = 0
  // What is on a way of its own to another height, and how tall it was when last seen.
  private growing = new Map<HTMLElement, number>()
  // By how much all of it has grown since the rows were noted; undefined: nothing did.
  private more?: number

  constructor(private pane: HTMLElement, private rows: HTMLElement) {}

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
    this.note = { rows: seen, tall: rows.offsetHeight, scroll: pane.scrollTop, width: pane.clientWidth, height: pane.clientHeight }
    // A row that has only just come and already changes by itself: what else changes in it meanwhile needs to know it.
    for (const part of this.growing.keys()) {
      const row = seen.find((one) => one.row.contains(part))?.row
      if (!row) continue
      const inside = this.inside.get(row), more = inside ? row.offsetHeight - inside.h : 0
      if (!inside) this.look(row)
      // What goes with the part besides its height: its margin, a piece of a pixel.
      else if (more && Math.abs(more) <= 2) this.shift(inside, part, more)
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
      if (document.hidden || !this.pane.clientWidth || this.pane.closest('[aria-hidden="true"], [data-covered]')) return
      if (this.running || unfolding(this.pane)) return this.later()
      // Something else has changed since, and is still to be seen to.
      if (this.note && this.note.rows.some(({ row, h }) => row.isConnected && row.offsetHeight !== h)) return
      this.stands()
      window.clearTimeout(this.timer)
      const from = this.pane.scrollTop, to = from + this.pane.clientHeight
      for (const { row, y, h } of this.note!.rows) if (y < to && y + h > from) this.look(row)
    }, STILL)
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
    const way = this.running?.ways.find((w) => w.row && (w.el === el || w.el.contains(el)))
    return way ? left(way) : 0
  }
  // His finger is down: what is under it stays there, and goes on as he lifts.
  hold(down: boolean) {
    this.running?.runs.forEach((run) => (down ? run.pause() : run.play()))
  }
  stop() {
    const was = this.running
    this.running = undefined
    was?.runs.forEach((run) => run.cancel())
    delete this.rows.dataset['goes']
  }
  gone() {
    window.clearTimeout(this.timer)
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
   *  into another state, its foot too (reading-place.ts): the way is what the screen shows, wherever he is. */
  go(rose: number | null, turned = false) {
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
    if (!grown.length && ![...ways.values()].some((way) => Math.abs(way) >= least)) {
      return before && !this.growing.size ? this.scrolled() : this.stands()
    }
    // On its way already: from where it is drawn now.
    const drawn = new Map<Element, number>(before?.ways.map((w) => [w.el, left(w)]))
    this.stop()
    const most = pane.clientHeight, from = pane.scrollTop - most, to = pane.scrollTop + 2 * most
    const clock = { duration: TAP_GLIDE.ms, easing: before ? 'ease-out' : 'ease-in-out', fill: 'backwards' as const }
    const tall = new Map(grown.map(({ row, h }) => [row, row.offsetHeight - h]))
    // All of it is read before anything is moved.
    const moves: Move[] = []
    const wayOf = (row: HTMLElement) => ways.get(row)! + (drawn.get(row) ?? 0), after = new Map(kept.map(({ row }, i) => [row, kept[i + 1]?.row]))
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
      moves.push({ el: row, by: Math.max(-most, Math.min(way, most)), opens: Math.max(more, 0), row: true })
      if (more) this.within(row, more, moves)
    }
    // So do the parts of a row, whether it has changed again or not.
    for (const { el, row } of before?.ways ?? []) {
      const by = drawn.get(el)!
      if (row || !el.isConnected || Math.abs(by) < 0.5) continue
      const known = moves.find((m) => m.el === el)
      if (known) known.by += by
      else moves.push({ el, by, opens: 0 })
    }
    this.stands()
    const next = { ways: [] as Way[], runs: [] as Animation[] }
    for (const { el, by, opens, row } of moves) {
      const from: Keyframe = {}, to: Keyframe = {}
      if (Math.abs(by) >= 0.5) { from['transform'] = `translateY(${by}px)`; to['transform'] = 'translateY(0)' }
      if (opens) { from['clipPath'] = cut(opens); to['clipPath'] = cut(0) }
      if (!Object.keys(from).length) continue
      const run = el.animate([from, to], clock)
      next.runs.push(run)
      next.ways.push({ el, run, row })
    }
    if (!next.runs.length) return
    // A row drawn past the list's end would make the list longer.
    this.rows.dataset['goes'] = ''
    this.running = next
    void Promise.allSettled(next.runs.map((run) => run.finished)).then(() => { if (this.running === next) this.stop() })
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
          if (more > 0 && box.height && y + box.height < row.offsetHeight - 8 && !/absolute|fixed/.test(getComputedStyle(part).position)) moves.push({ el: part, by: 0, opens: Math.min(box.height, more) })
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
const left = ({ el, run }: Way) => run.effect ? new DOMMatrix(getComputedStyle(el).transform).m42 : 0
