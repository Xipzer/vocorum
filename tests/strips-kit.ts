// What lies between two things to press that stand under each other (row-gaps.browser.test.ts): an empty strip, where a press
// does nothing though either would take it, or a px of the one that the other's reach has taken; and what lies under a larger
// one. Read as a press finds it, whatever the rules say.
import type { Page } from 'playwright-core'

export type Strip = {
  /** The upper one, the lower one, and what holds both. */ over: string; under: string; list: string
  /** `px` of the `gap` are nobody's; `taken`: whose own edge is the other's, or `all`: in a list, the first lies under the second whole. */
  px: number; gap: number; taken?: 'over' | 'under' | 'all'
  /** Both of one kind, or both (nearly) as wide as what holds them: rows. */ kind: boolean; wide: boolean
  words: [string, string]; box: [x: number, y: number, width: number, height: number]
}
/** What a press goes to, as dead-taps.ts knows a control. */
export const CONTROLS = 'button, a, summary, label, input, textarea, select, [role=button], [role=link], [role=menuitem], [role=menuitemcheckbox], [role=menuitemradio], [role=tab], [role=option], [role=switch], [role=checkbox], [role=radio], [role=textbox], [role=combobox]'

/** The empty strips of up to `most` px, and what is taken, among what scrolls together: a phone's list lies behind its chat. */
export const strips = (p: Page, most = 8): Promise<Strip[]> => p.evaluate(([controls, most]) => {
  // Whole px alone: Chromium asks for the px to the right of a point and below it, so one half a px over a row is the row's.
  const at = (x: number, y: number) => document.elementFromPoint(x, y)?.closest(controls) ?? null
  const called = (el: Element) => `${el.localName}${[...el.classList].map((c) => `.${c}`).join('')}`
  const laneOf = (el: Element | null): Element | null => el && (/auto|scroll/.test(getComputedStyle(el).overflowY) ? el : laneOf(el.parentElement))
  // A head that stays while its list scrolls lies over the rows: what is under it by now is not its neighbour.
  const headOf = (el: Element | null): Element | null => el && (getComputedStyle(el).position === 'sticky' ? el : headOf(el.parentElement))
  // A control with a layer over its whole card is as large as the card (`position: static`, its ::after placed in that), and the
  // card's own line round that layer may be nobody's.
  const cardOf = (el: HTMLElement) => {
    const { content, position } = getComputedStyle(el, '::after')
    return content !== 'none' && position === 'absolute' && getComputedStyle(el).position === 'static' ? el.offsetParent as HTMLElement | null : null
  }
  const all = [...document.querySelectorAll<HTMLElement>(controls)].filter((el) => el.checkVisibility({ visibilityProperty: true, opacityProperty: true }) && !el.parentElement!.closest(controls))
    .map((el) => { const card = cardOf(el); return { el, r: (card ?? el).getBoundingClientRect(), line: card?.clientTop ?? 0, lane: laneOf(el), head: headOf(el) } }).filter(({ r }) => r.width >= 16 && r.height >= 8 && r.bottom > 0 && r.top < innerHeight && r.right > 0 && r.left < innerWidth)
  const lies = (a: (typeof all)[number], b: (typeof all)[number]) => {
    const r = a.head !== b.head && a.head?.getBoundingClientRect()
    return r && r.bottom > b.r.top + 0.25 && r.top < b.r.bottom - 0.25
  }
  const out: Strip[] = []
  const put = (a: (typeof all)[number], b: (typeof all)[number], from: number, along: number, gap: number, px: number, taken?: Strip['taken']) => {
    let list: Element = a.el.parentElement!
    while (!list.contains(b.el)) list = list.parentElement!
    const room = list.getBoundingClientRect().width * 0.6
    out.push({ over: called(a.el), under: called(b.el), list: called(list), px, gap: Math.round(gap * 10) / 10, ...(taken && { taken }),
      kind: a.el.localName === b.el.localName && a.el.classList[0] === b.el.classList[0], wide: a.r.width >= room && b.r.width >= room,
      words: [a.el, b.el].map((el) => (el.innerText || el.getAttribute('aria-label') || '').trim().replace(/\s+/g, ' ').slice(0, 30)) as [string, string],
      box: [from, a.r.bottom, along, gap].map((n) => Math.round(n * 10) / 10) as Strip['box'] })
  }
  for (const a of all) {
    const middle = at(a.r.x + a.r.width / 2, a.r.y + a.r.height / 2), b = all.find(({ el }) => el === middle)
    if (b && b !== a && a.lane && b.lane === a.lane && b.r.left <= a.r.left && b.r.right >= a.r.right && b.r.width * b.r.height > a.r.width * a.r.height) put(a, b, a.r.left, a.r.width, 0, 0, 'all')
  }
  // Two reaches can leave a strip of a larger gap, so the gap is looked into further than the strip may be high.
  for (const a of all) for (const b of all) {
    const from = Math.max(a.r.left, b.r.left), along = Math.min(a.r.right, b.r.right) - from, end = a.r.bottom, start = b.r.top, gap = start - end
    if (a === b || a.lane !== b.lane || gap < -0.25 || gap > most * 3 || along < 16 || lies(a, b) || lies(b, a)) continue
    let px = 0, taken: Strip['taken']
    // Five places along the edge they share, or for a small one three near its middle: a round one ends sooner beside it.
    for (const n of along < 100 ? [0.4, 0.5, 0.6] : [0.1, 0.3, 0.5, 0.7, 0.9]) {
      const x = Math.round(from + along * n), last = at(x, Math.floor(end) - 1 - a.line), first = at(x, Math.ceil(start) + b.line)
      if (last === b.el && first === b.el) taken = 'over'
      else if (first === a.el && last === a.el) taken = 'under'
      if (last !== a.el || first !== b.el) continue
      const top = Math.ceil(end) - a.line, bottom = Math.floor(start) + b.line
      let empty = 0
      for (let y = top; y < bottom; y++) {
        const there = at(x, y)
        if (there && there !== a.el && there !== b.el) { empty = 0; break }
        if (!there) empty++
      }
      // One that nobody reaches into is as high as the gap, also where fewer whole px lie in it.
      if ((empty === bottom - top ? Math.max(empty, Math.round(gap)) : empty) <= most + a.line + b.line) px = Math.max(px, empty)
    }
    if (px || taken) put(a, b, from, along, gap, px, taken)
  }
  return out
}, [CONTROLS, most] as const)
