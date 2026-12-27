// A finger's fling on a list, as an iPhone and an iPad make one. A test browser has no momentum of its
// own, so the coast is modelled: the offset written along its path, whatever else writes it, with the
// events a real one gives. A real coast sends scroll as it moves and a single scrollend, after its last
// movement; an offset written by script is a scroll of its own, and the browser ends each one at once.
// Those ends are kept from the page. The last half second is slow, a pixel every 17 to 80 ms, and the
// list is still coasting then. Switching the list's scrolling off ends it, as on iOS.

import type { Locator } from 'playwright-core'

type Coast = { moving: boolean; slow: boolean; end?: number; top?: number }
type Marked = { __coast?: Coast; __by?: string }

/** Drags the list by 90 px and lets go; resolves at the let-go, with the list coasting. `far` px more
 *  over `ms`: over 0 toward newer messages (the finger goes up), under 0 toward older ones. `told`: false for a
 *  throw from a list caught while it still glides, of whose finger WebKit on iOS tells the page nothing. `swings`: at
 *  its top it goes on past it and back, and scrolls all the while, as an iPhone's does. `side`: px the finger goes to the
 *  left on its way, more than 90 for a slanted swipe that iOS lets the list glide on from all the same. */
export const fling = (list: Locator, far = 1400, ms = 900, told = true, swings = false, side = 0) => list.evaluate(async (el, { far, ms, told, swings, side }) => {
  const w = window as unknown as Marked
  const way = Math.sign(far)
  const coast: Coast = w.__coast = { moving: true, slow: false }
  const early = (e: Event) => { if (e.target === el && e.isTrusted) e.stopImmediatePropagation() }
  window.addEventListener('scrollend', early, true)
  const row = [...el.querySelectorAll<HTMLElement>('.message')].find((r) => r.getBoundingClientRect().top > el.getBoundingClientRect().top + 200)!
  const doc = document as unknown as { createTouch?: (...a: unknown[]) => Touch; createTouchList?: (...t: Touch[]) => TouchList }
  const old = (() => { try { new Touch({ identifier: 7, target: row, clientX: 0, clientY: 0 }); return false } catch { return true } })()
  const touch = (x: number, y: number) => (old ? doc.createTouch!(window, row, 7, x, y, x, y) : new Touch({ identifier: 7, target: row, clientX: x, clientY: y }))
  const touches = (t: Touch[]) => (old ? doc.createTouchList!(...t) : t) as unknown as Touch[]
  const fire = (type: string, t: Touch[], c: Touch[]) => told && row.dispatchEvent(new TouchEvent(type, { bubbles: true, cancelable: true, composed: true, touches: touches(t), targetTouches: touches(t), changedTouches: touches(c) }))
  const box = row.getBoundingClientRect(), x = box.left + 80, y = box.top + 20
  fire('touchstart', [touch(x, y)], [touch(x, y)])
  for (let i = 1; i <= 6; i++) {
    await new Promise((r) => requestAnimationFrame(r))
    fire('touchmove', [touch(x - side * i / 6, y - way * 15 * i)], [touch(x - side * i / 6, y - way * 15 * i)])
    el.scrollTop += way * 15
  }
  fire('touchend', [], [touch(x - side, y - way * 90)])
  const from = el.scrollTop, t0 = performance.now()
  // The slow end: when each of its pixels comes, after `ms`.
  const slow = [17, 17, 33, 33, 50, 50, 67, 67, 80, 80].reduce<number[]>((at, wait) => [...at, (at.at(-1) ?? 0) + wait], [])
  const main = far - way * slow.length
  let last = from
  const step = (now: number) => {
    // Caught by the next stroke.
    if (w.__coast !== coast) return window.removeEventListener('scrollend', early, true)
    // A frame held up by a busy machine carries a time from before the let-go: the coast has not begun yet.
    const t = Math.min(1, Math.max(0, (now - t0) / ms)), late = slow.filter((at) => now - t0 - ms >= at).length
    const off = getComputedStyle(el).overflowY === 'hidden'
    if (!off) {
      const to = from + main * (1 - (1 - t) * (1 - t)) + way * late
      coast.slow = t === 1
      if (to !== last) { w.__by = 'fling'; el.scrollTop = last = to; w.__by = undefined; if (swings && to < 0) el.dispatchEvent(new Event('scroll')) }
      if (late < slow.length) return void requestAnimationFrame(step)
    }
    // Two frames on, the ends of its last writes have come and gone.
    requestAnimationFrame(() => requestAnimationFrame(() => {
      window.removeEventListener('scrollend', early, true)
      Object.assign(coast, { moving: false, slow: false, end: performance.now(), top: el.scrollTop })
      el.dispatchEvent(new Event('scrollend'))
    }))
  }
  requestAnimationFrame(step)
}, { far, ms, told, swings, side })

/** A trackpad's stroke on an iPad and the glide the system runs after it, `far` px toward older messages
 *  over `ms`, with the wheel event of each step. The system keeps its own offset, on past the top and back,
 *  and writes it over any the page sets. Resolves when it has stopped, with the oldest
 *  row there was as it began and the two rows at the top of the view. */
export const glideUp = (list: Locator, far: number, ms: number) => list.evaluate(async (el, { far, ms }) => {
  const wheel = (dy: number) => el.dispatchEvent(new WheelEvent('wheel', { deltaY: dy, bubbles: true, cancelable: true }))
  // The system takes the offset as its first event goes out: nothing can land between the two.
  let y = el.scrollTop
  const from = y, t0 = performance.now(), oldest = el.querySelector('[id^="m-"]')!.id
  wheel(-1)
  for (let t = 0; t < 1;) {
    const now = await new Promise<number>((r) => requestAnimationFrame(r))
    t = Math.min(1, Math.max(0, (now - t0) / ms))
    const to = from - far * (1 - (1 - t) ** 3)
    wheel(to - y)
    y = to
    el.scrollTop = Math.max(0, y)
  }
  const top = el.getBoundingClientRect().top
  const rows = [...el.querySelectorAll('[id^="m-"]')], at = rows.findIndex((r) => r.getBoundingClientRect().bottom > top + 1)
  const [first, next] = [rows[at]!, rows[at + 1]!]
  return { oldest, first: first.id, next: next.id, y: Math.round(next.getBoundingClientRect().top - top), rows: rows.length }
}, { far, ms })

/** Resolves in the coast's slow end, with the list still moving. */
export const slowing = (list: Locator) => list.page().waitForFunction(() => (window as unknown as Marked).__coast?.slow, undefined, { polling: 'raf' })
/** Resolves once the list has stopped: when, and its offset then. */
export const coasted = async (list: Locator) => {
  await list.page().waitForFunction(() => (window as unknown as Marked).__coast?.moving === false)
  return list.page().evaluate(() => { const c = (window as unknown as Marked).__coast!; return { end: c.end!, top: c.top! } })
}
