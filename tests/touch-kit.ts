// Touch on a test page that does not depend on how loaded the machine is. A finger keeps its own
// clock: every event it sends carries the time the finger made it (Input.dispatchTouchEvent's
// `timestamp`), so the speed and the stillness the page reads from `event.timeStamp` are the
// finger's, not how fast a busy machine happens to deliver the commands. Waits are on what the page
// shows (a sheet at rest, a menu open), never on a span of real time.

import type { CDPSession, Locator, Page } from 'playwright-core'

type Point = { x: number; y: number; id?: number }
type Points = Point | Point[]

/** One hand on the screen: `down`, `move` and `up` or `cancel`. Each event carries its time: the real
 *  time it is sent, as a finger on the glass would, unless it is `quick`, part of a flick, which comes
 *  `step` ms after the one before (16 ms, a frame) however long the machine took to send it. So a
 *  flick reads as a flick under any load, while a slow stroke (a list scrolled natively, whose own
 *  momentum reads these times too) stays as slow as it really was. `rest(ms)` holds the finger still
 *  for that long before its next event, without a real wait: a release at rest. */
export async function finger(p: Page, { x = 0, step = 16, cdp }: { x?: number; step?: number; cdp?: CDPSession } = {}) {
  const session = cdp ?? await p.context().newCDPSession(p)
  let at = 0, last: Point[] = [{ x, y: 0 }]
  const stamp = (ms: number, quick: boolean) => { at = quick ? at + ms / 1000 : Math.max(at + ms / 1000, Date.now() / 1000) }
  const send = (type: 'touchStart' | 'touchMove' | 'touchEnd' | 'touchCancel', points: Point[]) =>
    session.send('Input.dispatchTouchEvent', { type, touchPoints: points, timestamp: at })
  const list = (y: number | Points, px?: number): Point[] =>
    typeof y === 'number' ? [{ x: px ?? last[0]!.x, y }] : Array.isArray(y) ? y : [y]
  return {
    down(y: number | Points, px?: number) {
      last = list(y, px)
      stamp(1, false)
      return send('touchStart', last)
    },
    move(y: number | Points, px?: number, { quick = false, ms = step }: { quick?: boolean; ms?: number } = {}) {
      last = list(y, px)
      stamp(quick ? ms : 1, quick)
      return send('touchMove', last)
    },
    up({ quick = false }: { quick?: boolean } = {}) {
      stamp(quick ? 8 : 1, quick)
      return send('touchEnd', [])
    },
    cancel({ quick = false }: { quick?: boolean } = {}) {
      stamp(quick ? 8 : 1, quick)
      return send('touchCancel', [])
    },
    /** Held still for `ms`: the next event comes that long after the last, or later. */
    rest(ms: number) { at += ms / 1000 },
  }
}
export type Finger = Awaited<ReturnType<typeof finger>>

// The page's side of the waits below, typed here as far as they use it: this file is also checked
// without the DOM's types. (Functions, not source text: the hub's page allows no eval.)
type Anim = { playState: string; effect: { getComputedTiming(): { endTime?: number | null } } | null; transitionProperty?: string; currentTime: number | null; pause(): void }
type PageWindow = {
  requestAnimationFrame(f: () => void): number
  document: { getAnimations(): Anim[]; querySelector(s: string): { getAnimations(o?: { subtree: boolean }): Anim[] } | null }
}

/** Two painted frames: what a step changed has been laid out and drawn. */
export const frames = (p: Page) => p.evaluate(() => {
  const w = globalThis as unknown as PageWindow
  return new Promise<void>((done) => w.requestAnimationFrame(() => w.requestAnimationFrame(() => done())))
})

/** Resolves once nothing under `selector` (the whole document without one) is still running a
 *  finite animation or transition: a sheet has reached its stop, a spring has settled. */
export const settle = (p: Page, selector?: string) =>
  p.waitForFunction((s) => {
    const d = (globalThis as unknown as PageWindow).document
    const root = s ? d.querySelector(s) : null
    if (s && !root) return true
    const all = root ? root.getAnimations({ subtree: true }) : d.getAnimations()
    return all.every((a) => a.playState !== 'running' || !Number.isFinite(a.effect?.getComputedTiming().endTime ?? Infinity))
  }, selector ?? null, { polling: 'raf' })

/** Arms `selector` before it is let go: the spring it is let go into (a transition of its own) is
 *  stopped `ms` into its run, as a frame `ms` after the lift would show it, so what a finger coming
 *  down then catches is the same however slowly the machine got there. Catching it (or anything else
 *  that ends the transition) takes it from there. Resolves the returned wait once it is stopped. */
export async function springAt(p: Page, selector: string, ms: number) {
  const key = `spring${Math.random().toString(36).slice(2)}`
  await p.evaluate(({ s, ms, key }) => {
    type El = { getAnimations(): Anim[]; addEventListener(t: string, f: (e: { target: unknown }) => void, o: object): void }
    const w = globalThis as unknown as PageWindow & Record<string, boolean>
    const el = w.document.querySelector(s) as unknown as El | null
    if (!el) throw Error(`No ${s}`)
    const stop = new AbortController()
    el.addEventListener('transitionrun', (e) => {
      if (e.target !== el) return
      for (const a of el.getAnimations()) if (a.transitionProperty !== undefined && a.playState === 'running') { a.pause(); a.currentTime = ms }
      w[key] = true
      stop.abort()
    }, { signal: stop.signal })
  }, { s: selector, ms, key })
  return () => p.waitForFunction((key) => (globalThis as unknown as Record<string, boolean>)[key] === true, key)
}

/** A long press: the finger goes down on `at` and stays until `opened` shows (the press's own menu or
 *  sheet), then lifts. The page's hold timer runs on the page's time, so the wait is for what it opens,
 *  however late a loaded machine fires it. */
export async function holdUntil(hand: Finger, at: Point, opened: Locator, { lift = true }: { lift?: boolean } = {}) {
  await hand.down(at.y, at.x)
  await opened.first().waitFor()
  if (lift) await hand.up()
}
