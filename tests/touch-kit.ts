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
  // The finger's own times, in ms on a clock nobody sets (performance.now()). The browser reads an
  // event's `timestamp` against the wall clock as it stands when the event arrives: an event dated T
  // happened (now - T) ago. So a time is put on the wall clock only as it is sent, by its age, and a
  // wall clock stepped in the middle of a stroke (a time sync) changes nothing: dated on the wall clock
  // itself, the events after the step read as seconds before or after the ones before it.
  let at = 0, last: Point[] = [{ x, y: 0 }]
  const stamp = (ms: number, quick: boolean) => { at = quick ? at + ms : Math.max(at + ms, performance.now()) }
  const send = (type: 'touchStart' | 'touchMove' | 'touchEnd' | 'touchCancel', points: Point[]) =>
    session.send('Input.dispatchTouchEvent', { type, touchPoints: points, timestamp: (Date.now() - (performance.now() - at)) / 1000 })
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
    rest(ms: number) { at += ms },
  }
}
export type Finger = Awaited<ReturnType<typeof finger>>

// The page's side of the waits below, typed here as far as they use it: this file is also checked
// without the DOM's types. (Functions, not source text: the hub's page allows no eval.)
type Anim = { playState: string; effect: { getComputedTiming(): { endTime?: number | null } } | null; transitionProperty?: string; currentTime: number | null; pause(): void; play(): void }
type PageWindow = {
  requestAnimationFrame(f: () => void): number
  document: { getAnimations(): Anim[]; querySelector(s: string): { getAnimations(o?: { subtree: boolean }): Anim[] } | null; addEventListener(t: string, f: () => void, o: object): void }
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

/** Resolves once `selector`'s scroll position has held for five painted frames and nothing in the
 *  page runs a finite animation: a smooth scroll or a fling has come to rest, however slowly the
 *  page draws. Frames, not time: a slow page takes as many frames for its scroll as a fast one. */
export const scrollRest = (p: Page, selector: string) =>
  p.waitForFunction((s) => {
    const w = globalThis as unknown as PageWindow & { scrollRest?: { top: number; held: number } }
    const el = w.document.querySelector(s) as unknown as { scrollTop: number } | null
    if (!el) return true
    const last = w.scrollRest
    w.scrollRest = { top: el.scrollTop, held: last && last.top === el.scrollTop ? last.held + 1 : 0 }
    const done = w.scrollRest.held >= 5 && w.document.getAnimations().every((a) => a.playState !== 'running' || !Number.isFinite(a.effect?.getComputedTiming().endTime ?? Infinity))
    if (done) delete w.scrollRest
    return done
  }, selector, { polling: 'raf' })

/** Arms `selector` before it is let go: the spring it is let go into (a transition of its own) is
 *  stopped `ms` into its run and waits there for the next finger. As that finger comes down the spring
 *  runs on from there, so the page is exactly as a finger landing `ms` after the lift finds it, however
 *  slowly the machine got there: caught, it is caught there; not caught, it goes on to its end in its
 *  own time, as it would have. Resolves the returned wait once the spring is stopped. */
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
      const held = el.getAnimations().filter((a) => a.transitionProperty !== undefined && a.playState === 'running')
      for (const a of held) { a.pause(); a.currentTime = ms }
      // Before anything of the page's hears that touch (capture, from the document).
      w.document.addEventListener('touchstart', () => { for (const a of held) if (a.playState === 'paused') a.play() }, { capture: true, once: true })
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
