// What leaps: something stands more than 2 px from where it stood a moment before, and nothing led the eye there. A press,
// an answer or a list that loads may leave all in its place, or move it in one glide that can be followed; never this.
import type { Page } from 'playwright-core'

/** One moment in which things leapt: the outermost of them, by how far, and how many in all went along. */
export type Leap = { at: number; x: number; y: number; what: string; count: number }
type State = { found: Leap[]; frames: number; stop: () => void }

/** From now on, until `leaps` asks: whatever of `within` he sees, each thing by itself, frame by frame. */
export const watchLeaps = (page: Page, within = 'body') => page.evaluate(recorder, within)
/** The same from the page's first drawing on: before it is opened. */
export const watchOpening = (page: Page) => page.addInitScript(recorder, 'body')

export const leaps = (page: Page) => page.evaluate(() => {
  const s = (window as unknown as { leaps: State }).leaps
  s.stop()
  return { found: s.found, frames: s.frames }
})

function recorder(within: string) {
  const w = window as unknown as { leaps?: State }
  w.leaps?.stop()
  // What moves others along with it, and what moves only what it is on.
  const ROOM = ['height', 'maxHeight', 'minHeight', 'width', 'maxWidth', 'gridTemplateRows', 'gridTemplateColumns', 'margin', 'marginTop', 'marginBottom', 'marginLeft', 'marginRight', 'padding', 'paddingTop', 'paddingBottom', 'paddingLeft', 'paddingRight', 'flexBasis', 'flexGrow', 'top', 'bottom', 'left', 'right', 'inset', 'gap']
  const DRAWN = ['transform', 'translate', 'scale', 'rotate']
  const label = (el: Element) => `${el.localName}${[...el.classList].slice(0, 2).map((c) => `.${c}`).join('')} "${(el.getAttribute('aria-label') ?? el.textContent ?? '').trim().replace(/\s+/g, ' ').slice(0, 32)}"`
  type Seen = { x: number; y: number; w: number; h: number; scroll: number }
  // How far, and in how many frames one after the other, a thing has moved since it last stood still.
  type Move = { x: number; y: number; frames: number; at: number; led: boolean }
  // Grown at its end, at its start or about its middle, it stands where it stood: what it pushed is asked for itself.
  const shift = (by: number, more: number) => [by, by + more / 2, by + more].sort((a, b) => Math.abs(a) - Math.abs(b))[0]!
  let before = new Map<Element, Seen>()
  const moving = new Map<Element, Move>()
  // What he types finds other rows, and those are there at once.
  let typed = -1e9
  const types = () => { typed = performance.now() }
  document.addEventListener('input', types, true)
  // Under a page or a sheet that covers it, nobody sees it go back to its place. A tip goes to what it names, at once.
  const seen = (el: Element) => {
    if (el.closest('[role=tooltip]')) return false
    const r = el.getBoundingClientRect(), [l, t] = [Math.max(r.left, 0), Math.max(r.top, 0)]
    const top = document.elementsFromPoint((l + Math.min(r.right, innerWidth)) / 2, (t + Math.min(r.bottom, innerHeight)) / 2)[0]
    return !top || el.contains(top) || top.contains(el) || getComputedStyle(el).pointerEvents === 'none'
  }
  const started = performance.now(), state: State = w.leaps = { found: [], frames: 0, stop: () => { running = false; document.removeEventListener('input', types, true) } }
  let running = true, ledBefore = false, drawnBefore: Element[] = []
  const look = () => {
    if (!running) return
    // Not on the screen yet: a page waits for its styles before it draws anything.
    if (!performance.getEntriesByName('first-paint').length) return void requestAnimationFrame(look)
    let led = false
    const drawn: Element[] = []
    for (const a of document.getAnimations()) {
      if (a.playState === 'paused' || a.playState === 'idle' || !(a.effect instanceof KeyframeEffect)) continue
      const frames = a.effect.getKeyframes()
      if (a.playState === 'running' && a.effect.getComputedTiming().iterations !== Infinity && frames.some((k) => ROOM.some((m) => m in k))) led = true
      if (a.effect.target && frames.some((k) => DRAWN.some((m) => m in k))) drawn.push(a.effect.target)
    }
    const now = new Map<Element, Seen>(), scrolls = new Map<Element, number>(), high = innerHeight, wide = innerWidth
    if (document.body) for (const root of document.querySelectorAll(within)) for (const el of [root, ...root.querySelectorAll('*')]) {
      if (el.closest('svg') && el.localName !== 'svg') continue
      const up = el.parentElement, scroll = up ? (scrolls.get(up) ?? 0) + up.scrollTop : 0
      scrolls.set(el, scroll)
      const r = el.getBoundingClientRect()
      if (r.width > 1 && r.height > 1 && r.bottom > 0 && r.top < high && r.right > 0 && r.left < wide) now.set(el, { x: r.left, y: r.top, w: r.width, h: r.height, scroll })
    }
    const leapt: Array<[Element, Move]> = []
    for (const [el, r] of now) {
      const was = before.get(el), m = moving.get(el)
      if (!was) { moving.delete(el); continue }
      const x = shift(r.x - was.x, r.w - was.w), y = shift(r.y - was.y, r.h - was.h)
      // Scrolled by its scroller, it stands where it stood in its list.
      const still = Math.abs(x) < 0.5 && (Math.abs(y) < 0.5 || Math.abs(y + r.scroll - was.scroll) < 0.5)
      if (!still) {
        const go = m ?? { x: 0, y: 0, frames: 0, at: performance.now() - started, led: false }
        go.x += x
        go.y += y
        go.frames++
        go.led ||= led || ledBefore || [...drawn, ...drawnBefore].some((d) => d.contains(el))
        moving.set(el, go)
      } else if (m) {
        moving.delete(el)
        // Over in up to three frames: nobody followed it.
        if (!m.led && m.frames <= 3 && (Math.abs(m.x) > 2 || Math.abs(m.y) > 2) && performance.now() - typed > 700 && seen(el)) leapt.push([el, m])
      }
    }
    for (const el of moving.keys()) if (!now.has(el)) moving.delete(el)
    const all = new Map(leapt)
    const outer = leapt.filter(([el, m]) => { const up = el.parentElement && all.get(el.parentElement); return !up || Math.abs(up.x - m.x) > 1 || Math.abs(up.y - m.y) > 1 })
    if (outer.length) {
      const [el, m] = outer.sort((a, b) => Math.hypot(b[1].x, b[1].y) - Math.hypot(a[1].x, a[1].y))[0]!
      state.found.push({ at: Math.round(m.at), x: Math.round(m.x), y: Math.round(m.y), what: outer.slice(0, 4).map(([e]) => label(e)).join(' | ') || label(el), count: leapt.length })
    }
    before = now
    ledBefore = led
    drawnBefore = drawn
    state.frames++
    requestAnimationFrame(look)
  }
  look()
}
