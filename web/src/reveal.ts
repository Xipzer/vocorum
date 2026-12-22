// Text that grows in steps, seen as a steady line of writing. The words come from an agent some
// twenty times a second, a handful at a time; drawn as they come they jump. What has just come is laid
// out at once, but painted clear (a CSS highlight: no element is added, nothing is laid out again) and
// uncovered letter by letter over the time to the next step. Selection, copying and a screen reader
// have the whole text all along. A browser without highlights, and Reduce motion, show each step whole.

import { reducedMotion } from './motion.ts'

const NAME = 'arriving'
// The time to the next step is taken from the last ones, within these. The text is never further behind than the most.
const LEAST_MS = 60
const MOST_MS = 300

const highlights = typeof CSS === 'undefined' ? undefined : (CSS as unknown as { highlights?: Map<string, unknown> }).highlights
const hidden = highlights && typeof Highlight === 'function' ? new Highlight() : null
if (hidden) highlights!.set(NAME, hidden)

/** How many letters show `dt` ms later: at a steady pace that reaches `whole` in `left` ms. */
export const uncovered = (shown: number, whole: number, left: number, dt: number) => (dt >= left ? whole : shown + ((whole - shown) * dt) / left)

export class Reveal {
  private shown = -1
  private whole = 0
  private left = 0
  private gap = 100
  private grewAt = 0
  private range: Range | null = null
  private drawn = -1
  private frame = 0

  /** Call as soon as the text of `el` has changed, before it is painted. */
  grew(el: HTMLElement) {
    const now = performance.now(), whole = el.textContent!.length
    // What is there as it appears, or text cut or replaced: shown as it is.
    if (!hidden || this.shown < 0 || whole < this.shown || document.hidden || reducedMotion()) {
      this.end()
      this.shown = this.whole = whole
      this.grewAt = now
      return
    }
    if (whole > this.whole) {
      this.gap += (Math.min(MOST_MS, Math.max(LEAST_MS, now - this.grewAt)) - this.gap) * 0.3
      this.grewAt = now
      this.left = this.gap
    }
    this.whole = whole
    if (this.shown >= whole) return
    this.drawn = -1
    this.cover(el)
    if (!this.frame) this.step(el, now)
  }

  end() {
    cancelAnimationFrame(this.frame)
    this.frame = 0
    if (this.range) hidden?.delete(this.range)
    this.range = null
    this.shown = this.whole
  }

  private step(el: HTMLElement, last: number) {
    this.frame = requestAnimationFrame(() => {
      const now = performance.now(), dt = now - last
      this.shown = uncovered(this.shown, this.whole, this.left, dt)
      this.left -= dt
      if (this.shown >= this.whole) return this.end()
      this.cover(el)
      this.step(el, now)
    })
  }

  // Everything from the last letter shown to the end is clear.
  private cover(el: HTMLElement) {
    const at = Math.floor(this.shown)
    if (at === this.drawn) return
    this.drawn = at
    const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
    let before = 0
    for (let node = walk.nextNode() as Text | null; node; node = walk.nextNode() as Text | null) {
      if (before + node.length > at) {
        const range = (this.range ??= document.createRange())
        range.setStart(node, at - before)
        range.setEndAfter(el.lastChild!)
        hidden!.add(range)
        return
      }
      before += node.length
    }
  }
}
