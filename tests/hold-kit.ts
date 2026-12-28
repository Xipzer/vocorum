// A finger on a row, the same in Chromium and WebKit: the page's own touch and pointer events, as
// iOS sends them (WebKit makes its touches the old way, as lists). A hold rests the finger, a drag
// moves it; `during` runs while the finger is still down.
import type { Locator, Page } from 'playwright-core'

/** It goes down `from` px into the row, or `at` a point of the screen. */
type Finger = { hold?: number; dx?: number; dy?: number; from?: number; at?: { x: number; y: number } }

const finger = (row: Locator, { hold = 0, dx = 0, dy = 0, from = 60, at: point }: Finger, phase: 'down' | 'move' | 'up') => row.evaluate(async (r, { hold, dx, dy, from, start, phase }) => {
  const w = window as unknown as { __finger?: { target: Element; x: number; y: number } }
  const doc = document as unknown as { createTouch?: (...a: unknown[]) => Touch; createTouchList?: (...t: Touch[]) => TouchList }
  const old = (() => { try { new Touch({ identifier: 1, target: r, clientX: 0, clientY: 0 }); return false } catch { return true } })()
  const touch = (target: Element, cx: number, y: number) => old ? doc.createTouch!(window, target, 1, cx, y, cx, y) : new Touch({ identifier: 1, target, clientX: cx, clientY: y })
  const list = (t: Touch[]) => (old ? doc.createTouchList!(...t) : t) as unknown as Touch[]
  const fire = (target: Element, type: string, t: Touch[], c: Touch[]) => target.dispatchEvent(new TouchEvent(type, { bubbles: true, cancelable: true, composed: true, touches: list(t), targetTouches: list(t), changedTouches: list(c) }))
  const point = (target: Element, type: string, x: number, y: number) => target.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, composed: true, pointerId: 31, pointerType: 'touch', isPrimary: true, clientX: x, clientY: y }))
  if (phase === 'down') {
    const b = r.getBoundingClientRect(), { x, y } = start ?? { x: b.left + Math.min(from, b.width / 2), y: b.top + Math.min(b.height / 2, 22) }
    const target = document.elementFromPoint(x, y)!
    w.__finger = { target, x, y }
    point(target, 'pointerdown', x, y)
    fire(target, 'touchstart', [touch(target, x, y)], [touch(target, x, y)])
    for (let i = 1; (dx || dy) && i <= 10; i++) {
      await new Promise(res => setTimeout(res, 20))
      const at = Object.assign(w.__finger, { x: x + (dx * i) / 10, y: y + (dy * i) / 10 })
      point(target, 'pointermove', at.x, at.y)
      fire(target, 'touchmove', [touch(target, at.x, at.y)], [touch(target, at.x, at.y)])
    }
    if (hold) await new Promise(res => setTimeout(res, hold))
    return
  }
  if (phase === 'move') {
    const from = { ...w.__finger! }
    for (let i = 1; i <= 10; i++) {
      await new Promise(res => setTimeout(res, 20))
      const at = Object.assign(w.__finger!, { x: from.x + (start!.x - from.x) * i / 10, y: from.y + (start!.y - from.y) * i / 10 })
      point(from.target, 'pointermove', at.x, at.y)
      fire(from.target, 'touchmove', [touch(from.target, at.x, at.y)], [touch(from.target, at.x, at.y)])
    }
    return
  }
  const { target, x, y } = w.__finger!
  point(target, 'pointerup', x, y)
  fire(target, 'touchend', [], [touch(target, x, y)])
  delete w.__finger
}, { hold, dx, dy, from, start: point, phase })

/** A finger held still on the row for `ms` (a hold is 500 ms); `during` runs 350 ms in (lit,
 *  before the menu comes) and `held` once the hold has fired, both before it lifts. */
export async function holdRow(row: Locator, { ms = 700, during, held }: { ms?: number; during?: () => Promise<void>; held?: () => Promise<void> } = {}) {
  const p = row.page()
  await finger(row, {}, 'down')
  // The test's own clock, never the wall's: this machine's wall clock steps 2.2 s ahead now and
  // then, which lifted a hold 350 ms in, before the page's 500 ms hold had fired.
  const t0 = performance.now()
  await p.waitForTimeout(350)
  if (during) await during()
  await p.waitForTimeout(Math.max(0, ms - (performance.now() - t0)))
  if (held) await held()
  await finger(row, {}, 'up')
}

/** A finger drawn sideways across the row by `dx`, then lifted. */
export async function dragRow(row: Locator, dx: number) {
  await finger(row, { dx, from: 200 }, 'down')
  await finger(row, {}, 'up')
}

/** A finger drawn up or down the screen at `x`, then lifted. */
export async function drawAt(page: Page, x: number, from: number, to: number) {
  const all = page.locator('body')
  await finger(all, { at: { x, y: from }, dy: to - from }, 'down')
  await finger(all, {}, 'up')
}

/** A finger that comes down at a point of the screen and stays, for what is done meanwhile; `to` slides it on, `up` lifts it. */
export async function fingerDown(page: Page, at: { x: number; y: number }) {
  const all = page.locator('body')
  await finger(all, { at }, 'down')
  return { to: (next: { x: number; y: number }) => finger(all, { at: next }, 'move'), up: () => finger(all, {}, 'up') }
}
