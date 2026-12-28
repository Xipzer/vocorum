// A pane that takes another size at a press (the Workspace: beside the chat, over it, the whole window) goes there from the
// size it had, all four of its edges in one move. What is in it is laid out once, for the size it goes to, and shows as far
// as the pane has opened: a page is not wrapped anew on every frame.
import { begin, motionAt, stillToGo } from './motion.ts'

const EDGES = ['left', 'top', 'width', 'height', 'paddingTop', 'paddingBottom'] as const
type Size = Record<(typeof EDGES)[number], string>
const running = new WeakMap<Element, () => void>()

/** The size `pane` has now, on its way or at rest. */
export function sizeOf(pane: HTMLElement): Size {
  const r = pane.getBoundingClientRect(), style = getComputedStyle(pane)
  return { left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px`, paddingTop: style.paddingTop, paddingBottom: style.paddingBottom }
}

/** `pane` has its new size by its styles, `from` is the one it had; `inside` is what fills it. */
export function sizeGlides(pane: HTMLElement, from: Size, inside: HTMLElement | null) {
  running.get(pane)?.()
  const { ms, ease } = motionAt(pane, '--move', '--ease-out')
  const to = sizeOf(pane)
  if (!ms || document.hidden || EDGES.every((e) => Math.abs(parseFloat(to[e]) - parseFloat(from[e])) < 1)) return
  if (inside) Object.assign(inside.style, { flex: 'none', width: `${inside.offsetWidth}px`, height: `${inside.offsetHeight}px` })
  const run = pane.animate([from, to], { duration: ms, easing: ease })
  const over = () => {
    run.onfinish = run.oncancel = null
    run.cancel()
    running.delete(pane)
    if (inside) for (const name of ['flex', 'width', 'height']) inside.style.removeProperty(name)
  }
  running.set(pane, over)
  run.onfinish = run.oncancel = over
}

// On a phone it stands at one of a few heights, its foot at the screen's. An edge drawn further up bit by bit is drawn by the page, which
// laid out all that is in it for each: busy, it stood where it was, and was then there at once. So it is laid out once, for the taller of the
// two, and the browser draws it as far down as it is lower.
type Way = { run: Animation; from: number; to: number; tall: number; shift: number; over: () => void }
const ways = new WeakMap<Element, Way>()
// What stands at its foot stays there, and what stands in its middle goes half as far. What he has scrolled may have less to scroll in a
// taller one.
const FOOT = '.wsm-foot, .pdf-pager, .wsp-coming', MIDDLE = '.wsp-empty, .not-loaded, .look-spoiler > *, .look-still, video.look-media', SCROLLS = '.look-body, .pdf-pages, .ws-table-wrap, .wsm-scroll'
/** How far under its edge its head begins: at the top of the screen, under the clock. */
const headIn = (sheet: HTMLElement) => sheet.clientTop + parseFloat(getComputedStyle(sheet.firstElementChild!).paddingTop)

/** The sheet as he sees it now, for where it goes next. */
export function standing(sheet: HTMLElement) {
  const way = ways.get(sheet), left = way ? stillToGo(way.run).left : 0
  return {
    going: Boolean(way),
    height: way ? way.to + (way.from - way.to) * left : sheet.getBoundingClientRect().height,
    head: headIn(sheet) + (way ? way.shift * left : 0),
    scrolled: [...sheet.querySelectorAll(SCROLLS)].map((el) => [el, el.scrollTop] as const),
  }
}
/** Where it was going, at once. */
export const arrives = (sheet: Element) => ways.get(sheet)?.over()

/** `sheet` has its new height by its styles, and goes there from how it was `standing`. */
export function heightGlides(sheet: HTMLElement, { height: from, head, scrolled }: ReturnType<typeof standing>) {
  const laid = ways.get(sheet)?.tall ?? from
  arrives(sheet)
  const { ms, ease } = motionAt(sheet, '--nav', '--nav-ease'), to = sheet.getBoundingClientRect().height, tall = Math.max(laid, to)
  if (!ms || document.hidden || Math.abs(from - to) < 1) return
  // First of all: what is in it is read as it is laid out for the way.
  if (tall > to) sheet.style.minHeight = `${tall}px`
  const runs: Animation[] = [], shift = head - headIn(sheet)
  /** `led`: how far its head is off its place in it, and all under that. `low`: how much of all that is under the screen. As it begins, and
   *  as it ends. */
  const goes = (el: Element, at: (low: number, led: number) => Keyframe) => runs.push(el.animate([at(tall - from + shift, shift), at(tall - to, 0)], { duration: ms, easing: ease }))
  goes(sheet, (low, led) => ({ translate: `0 ${low - led}px` }))
  if (shift) for (const el of sheet.children) goes(el, (_, led) => ({ translate: `0 ${led}px` }))
  for (const el of sheet.querySelectorAll(FOOT)) goes(el, (low) => ({ transform: `translateY(${-low}px)` }))
  for (const el of sheet.querySelectorAll<HTMLElement>(MIDDLE)) {
    // A film is as large as its room lets it be.
    const { videoWidth: w = 0, videoHeight: h = 0 } = el.parentElement!.querySelector('video') ?? {}, large = (low: number) => (w && h ? Math.min(el.offsetWidth / w, (el.offsetHeight - low) / h) : 1)
    goes(el, (low) => ({ transform: `translateY(${-low / 2}px) scale(${large(low) / large(0)})` }))
  }
  for (const [el, was] of scrolled) {
    const back = was - el.scrollTop, { top, bottom } = el.getBoundingClientRect()
    // Not the list itself: it cuts them at its edge, and the head of a table stays there.
    if (back > 0) for (const part of el.querySelectorAll(':scope > :not(table), :scope > table > tbody')) {
      const seen = part.getBoundingClientRect()
      if (seen.bottom > top && seen.top < bottom + back) runs.push(part.animate([{ translate: `0 ${-back}px` }, { translate: '0 0' }], { duration: ms, easing: ease }))
    }
  }
  const run = runs[0]!, over = () => {
    for (const one of runs) one.cancel()
    sheet.style.minHeight = ''
    ways.delete(sheet)
  }
  ways.set(sheet, { run, from, to, tall, shift, over })
  begin(runs, null)
  // On its way out it is as tall as it was.
  void run.finished.then(() => { if (ways.get(sheet)?.run === run && sheet.dataset['leaving'] === undefined) over() }, () => {})
}
