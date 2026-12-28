// Touch on a test page that does not depend on how loaded the machine is. A finger keeps its own
// clock: every event it sends carries the time the finger made it (Input.dispatchTouchEvent's
// `timestamp`), so the speed and the stillness the page reads from `event.timeStamp` are the
// finger's, not how fast a busy machine happens to deliver the commands. Waits are on what the page
// shows (a sheet at rest, a menu open), never on a span of real time.

import type { CDPSession, Locator, Page } from 'playwright-core'

type Point = { x: number; y: number; id?: number }
type Points = Point | Point[]

/** What fingers are sent through: Chromium's own touch line, or in WebKit, which has none, the events the page would have had
 *  of them, each at what its finger came down on. */
export async function touchLine(p: Page): Promise<Pick<CDPSession, 'send' | 'detach'>> {
  if (p.context().browser()?.browserType().name() !== 'webkit') return p.context().newCDPSession(p)
  const send = (_: string, { type, touchPoints }: { type: string; touchPoints: Point[] }) => p.evaluate(({ type, points }) => {
    // Loosely typed: this file is checked without the DOM's types too.
    const w = globalThis as any, on: Map<number, any> = w.__fingers ??= new Map(), kind = type.toLowerCase()
    const now = points.map(({ x, y, id }, i) => ({ x, y, id: id ?? i })), was = [...on.keys()]
    const touch = (id: number) => { const { target, x, y } = on.get(id); return new w.Touch({ identifier: id, target, clientX: x, clientY: y, pageX: x, pageY: y, screenX: x, screenY: y }) }
    const fire = (id: number, all: number[]) => {
      const { target, x, y } = on.get(id), touches = all.map(touch), init = { bubbles: true, cancelable: kind !== 'touchcancel', composed: true }
      const pointer = { touchstart: 'pointerdown', touchmove: 'pointermove', touchend: 'pointerup', touchcancel: 'pointercancel' }[kind]
      target.dispatchEvent(new w.PointerEvent(pointer, { ...init, pointerId: 40 + id, pointerType: 'touch', isPrimary: !id, clientX: x, clientY: y, button: kind === 'touchmove' ? -1 : 0, buttons: kind === 'touchend' ? 0 : 1 }))
      target.dispatchEvent(new w.TouchEvent(kind, { ...init, touches, targetTouches: touches.filter((t) => t.target === target), changedTouches: [touch(id)] }))
    }
    if (kind === 'touchend' || kind === 'touchcancel') {
      for (const id of was) fire(id, was.filter((other) => other > id))
      return on.clear()
    }
    for (const { x, y, id } of now) if (!on.has(id)) on.set(id, { target: w.document.elementFromPoint(x, y) ?? w.document.body, x, y }); else Object.assign(on.get(id), { x, y })
    for (const { id } of now) if (kind === 'touchmove' || !was.includes(id)) fire(id, [...on.keys()])
  }, { type, points: touchPoints })
  return { send, detach: async () => {} } as unknown as Pick<CDPSession, 'send' | 'detach'>
}

/** One hand on the screen: `down`, `move` and `up` or `cancel`. Each event carries its time: the real
 *  time it is sent, as a finger on the glass would, unless it is `quick`, part of a flick, which comes
 *  `step` ms after the one before (16 ms, a frame) however long the machine took to send it. So a
 *  flick reads as a flick under any load, while a slow stroke (a list scrolled natively, whose own
 *  momentum reads these times too) stays as slow as it really was. `rest(ms)` holds the finger still
 *  for that long before its next event, without a real wait: a release at rest. */
export async function finger(p: Page, { x = 0, step = 16, cdp }: { x?: number; step?: number; cdp?: CDPSession } = {}) {
  const session = cdp ?? await touchLine(p)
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
type Anim = { playState: string; effect: { getComputedTiming(): { endTime?: number | null; progress?: number | null } } | null; transitionProperty?: string; currentTime: number | null; pause(): void; play(): void }
type PageWindow = {
  requestAnimationFrame(f: () => void): number
  setTimeout(f: () => void): number
  document: { getAnimations(): Anim[]; querySelector(s: string): { getAnimations(o?: { subtree: boolean }): Anim[] } | null; addEventListener(t: string, f: () => void, o: object): void }
}

/** Two painted frames: what a step changed has been laid out and drawn. */
export const frames = (p: Page) => p.evaluate(() => {
  const w = globalThis as unknown as PageWindow
  return new Promise<void>((done) => w.requestAnimationFrame(() => w.requestAnimationFrame(() => done())))
})

/** Resolves once nothing under `selector` (the whole document without one) is still running a
 *  finite animation or transition: a sheet has reached its stop, a spring has settled. WebKit lists
 *  one that is over and holds nothing until it draws the next frame, and tells the place of an
 *  earlier one until then: on a busy machine, half way still. That frame is waited for too. */
export const settle = (p: Page, selector?: string) =>
  p.waitForFunction((s) => {
    const d = (globalThis as unknown as PageWindow).document
    const root = s ? d.querySelector(s) : null
    if (s && !root) return true
    const all = root ? root.getAnimations({ subtree: true }) : d.getAnimations()
    return all.every((a) => {
      const { endTime, progress } = a.effect?.getComputedTiming() ?? {}
      return !Number.isFinite(endTime ?? Infinity) || (a.playState === 'finished' ? progress !== null : a.playState !== 'running')
    })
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

/** Arms `selector` before it is let go: the spring it is let go into (transitions of its own, or what the
 *  page runs on it) is stopped `ms` into its run and waits there for the next finger. As that finger comes down the spring
 *  runs on from there, so the page is exactly as a finger landing `ms` after the lift finds it, however
 *  slowly the machine got there: caught, it is caught there; not caught, it goes on to its end in its
 *  own time, as it would have. Resolves the returned wait once the spring is stopped. `along`: what goes with it by a
 *  transition of its own (a sheet's foot), stopped at the same moment. */
export async function springAt(p: Page, selector: string, ms: number, along?: string) {
  const key = `spring${Math.random().toString(36).slice(2)}`
  await p.evaluate(({ s, ms, key, along }) => {
    type El = { getAnimations(): Anim[]; addEventListener(t: string, f: (e: { target: unknown }) => void, o: object): void }
    const w = globalThis as unknown as PageWindow & Record<string, boolean>
    const el = w.document.querySelector(s) as unknown as El | null
    if (!el) throw Error(`No ${s}`)
    const stop = new AbortController()
    const hold = () => {
      const runs = (it: { getAnimations(): Anim[] } | null | undefined) => (it?.getAnimations() ?? []).filter((a) => a.playState === 'running' && Number.isFinite(a.effect?.getComputedTiming().endTime ?? Infinity))
      if (stop.signal.aborted || !runs(el).length) return
      const held = [...runs(el), ...runs(along ? w.document.querySelector(along) : null)]
      for (const a of held) { a.pause(); a.currentTime = ms }
      // Before anything of the page's hears that touch (capture, from the document).
      w.document.addEventListener('touchstart', () => { for (const a of held) if (a.playState === 'paused') a.play() }, { capture: true, once: true })
      w[key] = true
      stop.abort()
    }
    el.addEventListener('transitionrun', (e) => { if (e.target === el) hold() }, { signal: stop.signal })
    // What the page runs itself tells of no start: it is there once the page is through with the lift.
    for (const type of ['touchend', 'touchcancel']) w.document.addEventListener(type, () => { w.setTimeout(hold) }, { capture: true, signal: stop.signal })
  }, { s: selector, ms, key, along })
  return () => p.waitForFunction((key) => (globalThis as unknown as Record<string, boolean>)[key] === true, key)
}

/** For a page whose fingers rest, and never as long as a press: call it before the page loads. The hold a finger
 *  begins as it comes down (gesture.ts, 450 ms and up) does not come due. It runs on the page's time, so between two
 *  commands a loaded machine made a long press of a short rest, and the app then keeps the moves after it to itself. */
export const shortRests = (p: Page) => p.addInitScript(() => {
  // Loosely typed: this file is checked without the DOM's types too.
  const w = globalThis as any, later = w.setTimeout
  let down = false
  for (const type of ['pointerdown', 'touchstart']) {
    w.addEventListener(type, () => { down = true }, { capture: true })
    w.addEventListener(type, () => { down = false })
  }
  w.setTimeout = (run: unknown, ms = 0, ...rest: unknown[]) => later.call(w, run, down && ms >= 450 ? 2 ** 31 - 1 : ms, ...rest)
})

/** A long press: the finger goes down on `at` and stays until `opened` shows (the press's own menu or
 *  sheet), then lifts. The page's hold timer runs on the page's time, so the wait is for what it opens,
 *  however late a loaded machine fires it. */
export async function holdUntil(hand: Finger, at: Point, opened: Locator, { lift = true }: { lift?: boolean } = {}) {
  await hand.down(at.y, at.x)
  await opened.first().waitFor()
  if (lift) await hand.up()
}

/** His median flick on the phone, as [how far, when] of each move: 101 px in 79 ms (the feel log),
 *  a move each frame of a 120 Hz screen, and the finger rolling off the glass at its end: a last
 *  move that goes nowhere. The lift comes 5 ms after it. */
export const FLICK: ReadonlyArray<readonly [number, number]> = [[10, 8], [20, 16], [30, 24], [40, 32], [51, 40], [61, 48], [71, 55], [81, 63], [91, 71], [101, 79], [101, 87]]

/** One finger's whole stroke from `from`, its events carrying the times given and not the machine's,
 *  the same in Chromium and WebKit (dispatched in the page: WebKit takes no raw touches). `way`: the
 *  direction the distances go. `held`: the finger stays down where it ends, for moveOn() and until liftOff(). `busy`: the page is, for so many
 *  ms, and hears of the finger before it has drawn another frame. Says when it came down, on the page's clock, and when the page
 *  was through with it. */
export const stroke = (p: Page, from: { x: number; y: number }, way: 'up' | 'down' | 'left' | 'right', moves: ReadonlyArray<readonly [number, number]>, held = false, busy = 0): Promise<readonly [number, number]> =>
  p.evaluate(({ from, way, moves, held, busy }) => {
    // Loosely typed: this file is checked without the DOM's types too.
    const w = globalThis as any, doc = w.document
    for (const until = w.performance.now() + busy; w.performance.now() < until;);
    const target = doc.elementFromPoint(from.x, from.y)
    const old = (() => { try { new w.Touch({ identifier: 1, target, clientX: 0, clientY: 0 }); return false } catch { return true } })()
    const touch = (x: number, y: number) => old ? doc.createTouch(w, target, 1, x, y, x, y) : new w.Touch({ identifier: 1, target, clientX: x, clientY: y })
    const list = (t: unknown[]) => old ? doc.createTouchList(...t) : t
    const start = w.performance.now()
    const send = (type: string, x: number, y: number, t: number) => {
      const one = touch(x, y), down = type === 'touchend' ? [] : [one]
      const pointer = new w.PointerEvent(type === 'touchstart' ? 'pointerdown' : type === 'touchend' ? 'pointerup' : 'pointermove', { bubbles: true, cancelable: true, composed: true, pointerId: 53, pointerType: 'touch', isPrimary: true, clientX: x, clientY: y })
      const e = new w.TouchEvent(type, { bubbles: true, cancelable: true, composed: true, touches: list(down), targetTouches: list(down), changedTouches: list([one]) })
      for (const event of [pointer, e]) { Object.defineProperty(event, 'timeStamp', { value: start + t }); target.dispatchEvent(event) }
    }
    const at = (d: number): [number, number] => [from.x + (way === 'left' ? -d : way === 'right' ? d : 0), from.y + (way === 'up' ? -d : way === 'down' ? d : 0)]
    send('touchstart', from.x, from.y, 0)
    for (const [d, t] of moves) send('touchmove', ...at(d), t)
    let [d, t] = moves.at(-1)!
    const lift = () => send('touchend', ...at(d), t + 5)
    if (!held) lift()
    else {
      w.__liftOff = lift
      w.__moveOn = (to: number, ms: number) => { [d, t] = [to, t + ms]; send('touchmove', ...at(d), t) }
    }
    return [start, w.performance.now()] as const
  }, { from, way, moves, held, busy })
/** The finger of a `held` stroke goes on to so many px from where it came down, `ms` after its last move on its own clock. */
export const moveOn = (p: Page, to: number, ms = 16) => p.evaluate(([to, ms]) => (globalThis as any).__moveOn(to, ms), [to, ms] as const)
/** The lift of a `held` stroke, 5 ms after its last move on the finger's own clock. */
export const liftOff = (p: Page) => p.evaluate(() => (globalThis as any).__liftOff())
