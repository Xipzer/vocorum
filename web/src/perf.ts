// The stall log: how long the page stayed busy after each hub event, by event type, and how
// long each key, click and newly opened chat took to show. A chat app should spend well under
// a frame on an event; anything of 50 ms or more is a stall someone can feel. This keeps the
// evidence on the device so a stall can be traced to its cause instead of guessed at. It holds
// event names, durations and sizes only: no message text, no keys, no ids. Read it with
// `perfLog()` in the console or `localStorage.perf`.

import { setsOff, moveStep } from './first-picture.ts'

const SLOW_MS = 50
const KEEP = 200

// `script` is the part of `ms` spent in the app's own code; the rest is the browser's (style, layout, paint, a wait).
type Total = { n: number; ms: number; script: number; max: number; slow: number }
type Slow = { at: number; type: string; ms: number; script: number; batch: number; page: string; nodes: number; hidden: boolean; parts?: Record<string, number> }

const totals: Record<string, Total> = {}
// Render time by part of the app, in profiling builds only (see web/vite.config.ts).
const renders: Record<string, { n: number; ms: number; max: number }> = {}
// How often each part was drawn, in every build: a part drawn for events it does not show is
// the usual cause of a stall.
const draws: Record<string, number> = {}
let parts: Record<string, number> = {}
const slow: Slow[] = []
let since = Date.now()
let clock = () => performance.now()
let first: { type: string; start: number; script?: number; waits?: number } | null = null
let batch = 0
let dirty = false
let closed: Array<() => void> = []

// A message port's task runs after React has rendered and committed what the event
// changed, so the gap is the script time the event cost. Style, layout and paint follow it.
const port = typeof MessageChannel === 'undefined' ? null : new MessageChannel()
if (port)
  port.port1.onmessage = () => {
    if (!first) return
    const ms = clock() - first.start
    const split = Object.keys(parts).length ? Object.fromEntries(Object.entries(parts).map(([k, v]) => [k, Math.round(v)])) : undefined
    timed(first.type, ms, first.script ?? ms, batch, split)
    first = null
    batch = 0
    parts = {}
    const waiting = closed
    closed = []
    for (const resolve of waiting) resolve()
  }

/** Counts one timing under its type, and keeps it with its circumstances if someone could feel it. */
export function timed(type: string, ms: number, script = ms, batch = 1, split?: Record<string, number>) {
  if (moving) {
    moving.script += script
    moving.marks.push([clock(), `${type} ${Math.round(script)} ms`])
  }
  const total = (totals[type] ??= { n: 0, ms: 0, script: 0, max: 0, slow: 0 })
  total.n++
  total.ms += ms
  total.script += script
  if (ms > total.max) total.max = ms
  dirty = true
  if (ms < SLOW_MS) return
  total.slow++
  const route = typeof location === 'undefined' ? '' : location.hash
  const page = route.startsWith('#/c/') ? 'chat' : route.replace(/^#\/?/, '').split('/')[0] || 'home'
  const dom = typeof document === 'undefined' ? null : document
  slow.push({ at: Date.now(), type, ms: Math.round(ms), script: Math.round(script), batch, page, nodes: dom?.getElementsByTagName('*').length ?? 0, hidden: dom?.hidden ?? false, ...(split && { parts: split }) })
  if (slow.length > KEEP) slow.splice(0, slow.length - KEEP)
}

// What the person does, as the browser times it: from a key or a click to the next frame
// painted after its handlers ran. The browser reports only those of 16 ms or more, so the
// counts are of the ones that missed a frame, not of every key.
// A key of 100 ms or more says where the time went, in ms from the press: `wait`, until the page was told of it (more: it
// was busy), and `input`, until its letter came. A phone's keyboard may hold a letter back, and no page can change that.
const KEY_MS = 100
const presses: Array<{ at: number; input?: number }> = []
const keyParts = (e: PerformanceEventTiming) => {
  const input = presses.find((p) => Math.abs(p.at - e.startTime) < 2)?.input
  return { wait: Math.round(e.processingStart - e.startTime), ...(input !== undefined && { input: Math.round(input) }) }
}
if (typeof PerformanceObserver !== 'undefined' && PerformanceObserver.supportedEntryTypes?.includes('event'))
  new PerformanceObserver((list) => {
    for (const e of list.getEntries() as PerformanceEventTiming[]) if (e.name === 'keydown' || e.name === 'click') timed(e.name, e.duration, e.processingEnd - e.processingStart, 1, e.name === 'keydown' && e.duration >= KEY_MS ? keyParts(e) : undefined)
  }).observe({ type: 'event', durationThreshold: 16, buffered: true } as PerformanceObserverInit)

// Frames of 100 ms and more, whatever they came from: when, how long, what ran in them and which hub events came since
// the frame before, and how long after his last send. A clock that skips or dots that stand still are read from here.
// Kinds, positions in the app's file and numbers only. (Chromium: the computers' apps.)
type LongFrame = { at: number; ms: number; blocked: number; drawing: number; ran: string[]; events: Record<string, number>; sent?: number }
type FrameTiming = PerformanceEntry & { blockingDuration: number; styleAndLayoutStart: number; scripts: Array<PerformanceEntry & { invokerType: string; sourceCharPosition: number }> }
const LONG_MS = 100
const longFrames: LongFrame[] = []
let heard: Record<string, number> = {}
let sentAt = -1e9
if (typeof PerformanceObserver !== 'undefined' && PerformanceObserver.supportedEntryTypes?.includes('long-animation-frame'))
  new PerformanceObserver((list) => {
    for (const e of list.getEntries() as FrameTiming[]) {
      if (e.duration < LONG_MS) continue
      const since = Math.round(e.startTime + e.duration - sentAt)
      longFrames.push({
        at: Math.round(performance.timeOrigin + e.startTime), ms: Math.round(e.duration), blocked: Math.round(e.blockingDuration),
        drawing: e.styleAndLayoutStart ? Math.round(e.startTime + e.duration - e.styleAndLayoutStart) : 0,
        ran: [...e.scripts].sort((a, b) => b.duration - a.duration).slice(0, 3).map((x) => `${x.invokerType} ${x.sourceCharPosition} ${Math.round(x.duration)} ms`),
        events: heard, ...(since < 60_000 && { sent: since }),
      })
      heard = {}
      if (longFrames.length > KEEP) longFrames.splice(0, longFrames.length - KEEP)
      dirty = true
    }
    heard = {}
  }).observe({ type: 'long-animation-frame', buffered: true })

/** React Profiler callback: render time by part, also charged to the event being timed. */
export function rendered(id: string, _phase: string, actual: number) {
  const r = (renders[id] ??= { n: 0, ms: 0, max: 0 })
  r.n++
  r.ms += actual
  if (actual > r.max) r.max = actual
  if (first) parts[id] = (parts[id] ?? 0) + actual
  dirty = true
}

/** Called by a part of the app each time it is drawn. */
export function drawn(part: string) {
  draws[part] = (draws[part] ?? 0) + 1
  dirty = true
}

/**
 * Called when the parts have been told of the events that came together (store.ts, a burst). React
 * renders in a microtask queued by that, so a microtask queued now runs once the render is
 * committed: the gap is the script time alone, of all of them. The time to the task after it also
 * counts layout and paint, and any delay the browser adds to a hidden window's tasks, which is
 * not work at all.
 */
export function eventsTold() {
  const timing = first
  if (!timing || timing.script !== undefined) return
  goesOn()
  timing.script = -1
  port?.port2.postMessage(0)
  queueMicrotask(() => {
    timing.script = clock() - timing.start
  })
}

/** Called when the events so far are applied and are told only later (a page nobody sees): the wait is no work. */
export function eventsWait() {
  if (first && first.script === undefined) first.waits = clock()
}
function goesOn() {
  if (first?.waits === undefined) return
  first.start += clock() - first.waits
  first.waits = undefined
}

/** Called as each hub event is applied. Those that are told together are timed together, under the first. */
export function eventApplied(type: string) {
  heard[type] = (heard[type] ?? 0) + 1
  if (moving) {
    moving.events[type] = (moving.events[type] ?? 0) + 1
    moving.marks.push([clock(), type])
  }
  countWhileTyping(type)
  if (!port) return
  batch++
  if (first) return goesOn()
  first = { type, start: clock() }
}

// Runs of the agents, by their own clock (run-watch.ts): how many were seen, how often one that went on did not show as going
// and for how long, by whose word that was, and how often its time was lost while it worked.
export const runLog = { seen: 0, clockLost: 0, away: {} as Record<string, { n: number; ms: number; max: number }> }

// Whether the app's web view draws at the screen's full rate, as the app wrote it on the page: "off" where nothing holds
// it near 60, else why not. Without it a log of 60 pictures a second does not say whose limit that was.
const fullRate = () => document.documentElement.dataset['fullRate']
// "on" once the iPhone's app has slowed a small endless sign. Missing though signs run: an older app, or its WebKit moves
// them by itself.
const slowSigns = () => document.documentElement.dataset['slowSigns']

function save() {
  if (!dirty) return
  dirty = false
  const rounded = Object.fromEntries(Object.entries(totals).map(([type, t]) => [type, { n: t.n, ms: Math.round(t.ms), script: Math.round(t.script), max: Math.round(t.max), slow: t.slow }]))
  try {
    const parts = Object.fromEntries(Object.entries(renders).map(([id, r]) => [id, { n: r.n, ms: Math.round(r.ms), max: Math.round(r.max) }]))
    const log = JSON.stringify({ since, saved: Date.now(), slowMs: SLOW_MS, totals: rounded, draws, renders: parts, slow, motionTotals, motions, longFrames, keys: keyLog(), scenes, runs: runLog, fullRate: fullRate(), slowSigns: slowSigns() })
    localStorage.setItem('perf', log)
    // And to the hub, so a phone's log can be read where the hub runs (no text, no ids in it).
    void fetch('/client/perf', { method: 'PUT', body: log, headers: { 'content-type': 'application/json' }, credentials: 'same-origin', keepalive: log.length < 60_000 }).catch(() => {})
  } catch {
    // Storage full or unavailable: the log is a diagnostic, never a reason to fail.
  }
}

// What the page holds, every 30 s while it is shown, so memory the system measures from outside (the
// GPU memory of an app's web view, item 74) can be laid beside what was on screen then. Counts and
// sizes only: the kind of view (never which), elements, the chat's rows, pictures and their decoded
// size against the size they are drawn at, videos, canvases, running animations, the window. The last
// two hours are kept and go out with the log.
export type Scene = { at: number; view: string; w: number; h: number; dpr: number; nodes: number; rows: number; imgs: number; imgsDecodedMB: number; imgsShownMB: number; imgsOver2x: number; videos: number; canvases: number; animations: number; heapMB?: number }
const scenes: Scene[] = []
const SCENES_KEPT = 240
export function scene(): Scene {
  const dpr = window.devicePixelRatio || 1
  let decoded = 0, shown = 0, over = 0, count = 0
  for (const img of document.images) {
    if (!img.complete || !img.naturalWidth) continue
    count++
    const full = img.naturalWidth * img.naturalHeight * 4
    // What it would weigh decoded at the size it is drawn (in device pixels).
    const drawn = Math.min(full, img.clientWidth * dpr * img.clientHeight * dpr * 4)
    decoded += full
    shown += drawn
    if (drawn > 0 && full > drawn * 4) over++
  }
  const hash = location.hash
  const view = hash === '#/inbox' ? 'mentions' : hash.startsWith('#/x/') ? 'page' : hash.startsWith('#/c/') ? 'chat' : 'other'
  const heap = (performance as unknown as { memory?: { usedJSHeapSize: number } }).memory?.usedJSHeapSize
  const mb = (bytes: number) => Math.round(bytes / 104857.6) / 10
  return {
    at: Date.now(), view, w: innerWidth, h: innerHeight, dpr,
    nodes: document.getElementsByTagName('*').length,
    rows: document.querySelectorAll('.message').length,
    imgs: count, imgsDecodedMB: mb(decoded), imgsShownMB: mb(shown), imgsOver2x: over,
    videos: document.getElementsByTagName('video').length, canvases: document.getElementsByTagName('canvas').length,
    animations: typeof document.getAnimations === 'function' ? document.getAnimations().length : 0,
    ...(heap !== undefined && { heapMB: mb(heap) }),
  }
}
if (port && typeof window !== 'undefined' && typeof document !== 'undefined') {
  window.setInterval(() => {
    if (document.hidden) return
    scenes.push(scene())
    if (scenes.length > SCENES_KEPT) scenes.splice(0, scenes.length - SCENES_KEPT)
    dirty = true
  }, 30_000)
}

// Saved every five minutes, and as the page is hidden or closed. WebKit's apps keep local
// storage in a write-ahead file they do not fold back while running: saved every 15 s, the log
// grew it by about 470 MB a day on a Mac.
if (port && typeof window !== 'undefined' && typeof document !== 'undefined') {
  window.setInterval(save, 300_000)
  window.addEventListener('pagehide', save)
  document.addEventListener('visibilitychange', () => { if (document.hidden) save() })
}

/** For tests and the console (`perfLog()`). */
export const perfLog = () => ({ since, totals, draws, slow, motionTotals, motions, longFrames, keys: keyLog(), scenes, runs: runLog, feel: [...felt], ...(typeof document !== 'undefined' && { fullRate: fullRate(), slowSigns: slowSigns(), scene: scene() }) })
if (typeof window !== 'undefined') Object.assign(window, { perfLog })

/** For tests: resolves when the event being timed has been measured (its next task ran). */
export const measured = () => new Promise<void>((resolve) => (first ? closed.push(resolve) : resolve()))

/** For tests: measure with this clock instead of the page's. */
export function useClock(now: () => number) {
  clock = now
}

// Motion: whether the screen kept moving while something moved on it. For each move of 150 ms or
// more (an animate() call, a CSS animation or transition, a finger dragging), the frames the page
// painted, the longest gap between two of them and the frames lost, and what landed meanwhile:
// hub events by type, answers to the app's own requests by the shape of their route (no ids),
// and the script those cost. A move that stutters only when an answer lands says the cause is the
// work the answer brings, not the move. Names and numbers only, as the rest of the log.
type Motion = { at: number; what: string; page: string; ms: number; frames: number; frame: number; worst: number; dropped: number; script: number; events: Record<string, number>; fetched: Record<string, number>; inWorst: string[]; also: string[]; scrolled: number; keyboard: number; handled: number; first?: First }
// A first frame that came late says where its time went, in ms: `set`, the app's own work that set the move off; `wait`, from
// there until the page drew at all; `draw`, the page's own thread in that frame (styles, layout, paint). What is left of
// `gap`, until the next frame, was spent outside the page: its graphics, or the app around it.
type First = { gap: number; set?: number; wait: number; draw?: number }
type MotionTotal = { n: number; dropped: number; worst: number; janky: number; withAnswer: number; jankyWithAnswer: number }
const motions: Motion[] = []
const motionTotals: Record<string, MotionTotal> = {}
const KEEP_MOTIONS = 200
let moving: { what: string; start: number; ends: number; frames: number[]; script: number; events: Record<string, number>; fetched: Record<string, number>; marks: Array<[number, string]>; also: string[]; scrolled: number; keyboard: number; lastScroll: number; handled: number; feel: Feel[]; set?: number; wait?: number; draw?: number } | null = null
let running = 0

const nameOf = (el: Element | null) => {
  if (!el) return 'page'
  const classes = typeof el.className === 'string' ? el.className.split(/\s+/).filter((c) => c && !/\d{5,}/.test(c)).slice(0, 2) : []
  return [el.tagName.toLowerCase(), ...classes].join('.')
}
const routeOf = (url: string) => {
  try {
    return new URL(url, location.href).pathname.replace(/\/\d{5,}/g, '/:id').replace(/\/[0-9a-f-]{20,}/gi, '/:id')
  } catch {
    return 'other'
  }
}

// The app's own handlers for a finger, a scroll, a pointer or a wheel: a pan that works on every
// touch or scroll event does that work inside the frames it is trying to paint, and no hub event
// or answer shows it. So the app adds those listeners through listen(), and gives React the
// handlers for them through handling() (tests/move-listeners.test.ts holds every one to it, so a
// new gesture is timed without anyone remembering). While a move runs their time is summed for
// it (handled), and one of 4 ms or more is marked so the longest gap can name it. With nothing
// moving, a handler is called as it is.
export type MoveEvents = { touchstart: TouchEvent; touchmove: TouchEvent; touchend: TouchEvent; touchcancel: TouchEvent; scroll: Event; pointermove: PointerEvent; wheel: WheelEvent }
const timedHandlers = new WeakMap<object, Map<string, unknown>>()

/** The handler, timed while a move runs. The same handler gives the same function back; none gives none. */
export function handling<F>(type: keyof MoveEvents, fn: F): F {
  if (typeof fn !== 'function') return fn
  const call = fn as unknown as (this: unknown, ...args: unknown[]) => unknown
  let mine = timedHandlers.get(call)
  if (!mine) timedHandlers.set(call, (mine = new Map()))
  let timedFn = mine.get(type) as F | undefined
  if (!timedFn) {
    timedFn = function (this: unknown, ...args: unknown[]) {
      if (!moving) return call.apply(this, args)
      const from = clock()
      try {
        return call.apply(this, args)
      } finally {
        const ms = clock() - from
        if (moving) {
          moving.handled += ms
          // Marked at its start: a frame's time is when it began, so work done inside the frame
          // would otherwise fall after it, into the next gap.
          if (ms >= 4) moving.marks.push([from, `${type} handler ${Math.round(ms)} ms`])
        }
      }
    } as F
    mine.set(type, timedFn)
  }
  return timedFn
}

/** Adds a listener for a finger, a scroll, a pointer or a wheel, timed as above. Returns what takes it off. */
export function listen<K extends keyof MoveEvents>(target: EventTarget, type: K, fn: (e: MoveEvents[K]) => void, options?: boolean | AddEventListenerOptions) {
  const timedFn = handling(type, fn) as EventListener
  target.addEventListener(type, timedFn, options)
  return () => target.removeEventListener(type, timedFn, options)
}

/** What the app did to set the running move off, in ms: work that comes before the move's first frame. */
export const setOff = (ms: number) => { if (moving && !moving.frames.length) moving.set = ms }

let asked = 0
function frame(now: number) {
  if (!moving) return
  if (moving.frames.push(now) === 1) {
    const m = moving, at = clock(), drawn = new MessageChannel()
    m.wait = at - m.start
    drawn.port1.onmessage = () => { m.draw = clock() - at; drawn.port1.close() }
    drawn.port2.postMessage(0)
  }
  if (running > 0 || now < moving.ends) asked = requestAnimationFrame(frame)
  else finishMotion()
}

function startMotion(what: string, ms: number) {
  const now = clock()
  if (!moving) {
    moving = { what, start: now, ends: now + ms, frames: [], script: 0, events: {}, fetched: {}, marks: [], also: [], scrolled: 0, keyboard: 0, lastScroll: -1e9, handled: 0, feel: [] }
    asked = requestAnimationFrame(frame)
  } else {
    // Another move while one runs (the keyboard under a drag, a sheet closing during a swipe): the
    // overlaps are where a phone stutters, so each one is named, and marked when it began.
    moving.ends = Math.max(moving.ends, now + ms)
    if (what !== moving.what && !moving.also.includes(what) && moving.also.length < 6) moving.also.push(what)
    moving.marks.push([now, `move ${what}`])
  }
}

/** The screen's frame from the gaps between painted frames, and the frames lost in them. */
export function framesLost(gaps: number[]) {
  const sorted = [...gaps].sort((a, b) => a - b)
  const middle = sorted[Math.floor(sorted.length / 2)] ?? 1000 / 60
  const beat = [1000 / 144, 1000 / 120, 1000 / 90, 1000 / 60, 1000 / 48, 1000 / 30].reduce((a, b) => (Math.abs(b - middle) < Math.abs(a - middle) ? b : a))
  return { beat, dropped: lostAt(gaps, beat) }
}
const lostAt = (gaps: number[], beat: number) => gaps.reduce((n, gap) => (gap > beat * 1.5 ? n + Math.round(gap / beat) - 1 : n), 0)

const firstOf = (m: NonNullable<typeof moving>, gap: number): First => ({ gap: Math.round(gap), ...(m.set !== undefined && { set: Math.round(m.set) }), wait: Math.round(m.wait ?? 0), ...(m.draw !== undefined && { draw: Math.round(m.draw) }) })

function finishMotion() {
  const m = moving
  moving = null
  cancelAnimationFrame(asked)
  if (!m) return
  const gaps = m.frames.slice(1).map((t, i) => t - m.frames[i]!)
  // Each gesture timed in this move: the frames lost from its touch on, at the rate the whole move
  // kept (a gesture's own few frames are too few to tell the screen's rate from).
  for (const f of m.feel) {
    // A scroll until its list stood still: one of a second beside a voice of three minutes had the lost frames of
    // all three.
    const from = m.frames.findIndex((t) => t >= f.start), to = f.scroll && Math.max(f.to ?? 0, m.frames.filter((t) => t <= f.start + WATCH_MS).length)
    f.lost = from < 0 || gaps.length < 2 ? 0 : lostAt(gaps.slice(from, to), framesLost(gaps).beat)
    settle(f)
  }
  if (m.frames.length < 3) return
  // The display's frame, from the gaps it kept: 8.3 ms on his 120 Hz phone, 16.7 ms at 60. The
  // middle gap, put on the nearest real screen rate: at 120 Hz WebKit's gaps wander between 7 and 9
  // ms, and a frame read as 7 ms counted every 11 ms gap as one lost.
  const { beat, dropped } = framesLost(gaps)
  let worstAt = 0
  for (let i = 0; i < gaps.length; i++) if (gaps[i]! > gaps[worstAt]!) worstAt = i
  const worst = gaps[worstAt]!
  const [from, to] = [m.frames[worstAt]!, m.frames[worstAt + 1]!]
  const inWorst = m.marks.filter(([t]) => t >= from - 1 && t <= to + 1).map(([, label]) => label).slice(0, 8)
  const answered = Object.keys(m.fetched).length > 0
  const total = (motionTotals[m.what] ??= { n: 0, dropped: 0, worst: 0, janky: 0, withAnswer: 0, jankyWithAnswer: 0 })
  total.n++
  total.dropped += dropped
  total.worst = Math.max(total.worst, Math.round(worst))
  if (dropped > 0) total.janky++
  if (answered) total.withAnswer++
  if (dropped > 0 && answered) total.jankyWithAnswer++
  const route = typeof location === 'undefined' ? '' : location.hash
  const page = route.startsWith('#/c/') ? 'chat' : route.replace(/^#\/?/, '').split('/')[0] || 'home'
  motions.push({ at: Date.now(), what: m.what, page, ms: Math.round(m.frames.at(-1)! - m.frames[0]!), frames: m.frames.length, frame: Math.round(beat * 10) / 10, worst: Math.round(worst), dropped, script: Math.round(m.script), events: m.events, fetched: m.fetched, inWorst, also: m.also, scrolled: m.scrolled, keyboard: m.keyboard, handled: Math.round(m.handled), ...(gaps[0]! > beat * 1.5 && { first: firstOf(m, gaps[0]!) }) })
  if (motions.length > KEEP_MOTIONS) motions.splice(0, motions.length - KEEP_MOTIONS)
  dirty = true
}

// Moves end however they end: finished, cancelled, or the element gone.
const ended = () => {
  running = Math.max(0, running - 1)
}
// To count a move's frames the page has to work for each of them, which it need not for what the graphics chip moves alone: a
// seventh of all it did while an agent worked. What his hand set off is counted each time, what comes by itself the first time and
// then one time in eight.
const HAND_MS = 2000, ONE_IN = 8
const byItself = new Map<string, number>()
function counted(what: string) {
  if (moving || clock() - touched < HAND_MS) return true
  const n = byItself.get(what) ?? 0
  byItself.set(what, n + 1)
  return n % ONE_IN === 0
}
const lengthOf = (a: Animation) => {
  const end = a.effect?.getComputedTiming().endTime
  return typeof end === 'number' && Number.isFinite(end) ? end : Infinity
}

if (typeof window !== 'undefined' && typeof Element !== 'undefined' && typeof requestAnimationFrame !== 'undefined') {
  const animate = Element.prototype.animate
  Element.prototype.animate = function (this: Element, ...args: Parameters<Element['animate']>) {
    const a = animate.apply(this, args)
    changed()
    const ms = lengthOf(a)
    // A spinner runs for ever: it is not a move.
    if (ms >= 150 && ms <= 3000 && counted(nameOf(this))) {
      running++
      startMotion(nameOf(this), ms)
      setsOff(this, a, ms, touched)
      a.finished.then(ended, ended)
    }
    return a
  }
  const css = (e: Event) => {
    const el = e.target instanceof Element ? e.target : null
    if (!el?.getAnimations) return
    const name = (e as AnimationEvent).animationName ?? (e as TransitionEvent).propertyName
    const a = el.getAnimations().find((x) => ('animationName' in x ? (x as CSSAnimation).animationName : (x as CSSTransition).transitionProperty) === name)
    const ms = a ? lengthOf(a) : 0
    if (!a || ms < 150 || ms > 3000 || !counted(nameOf(el))) return
    running++
    startMotion(nameOf(el), ms)
    setsOff(el, a, ms, touched)
    a.finished.then(ended, ended)
  }
  document.addEventListener('animationstart', css, true)
  document.addEventListener('transitionrun', css, true)
  // A finger dragging something: from its first move to its lift.
  let dragging = false
  document.addEventListener('touchmove', () => {
    if (dragging) return
    dragging = true
    running++
    startMotion('drag', 0)
  }, { capture: true, passive: true })
  const lift = () => {
    if (!dragging) return
    dragging = false
    ended()
  }
  document.addEventListener('touchend', lift, { capture: true, passive: true })
  // Out of sight nothing is painted: what moved is over. Counted on, half an hour in the pocket was 266,000 lost frames.
  document.addEventListener('visibilitychange', () => { if (document.hidden) finishMotion() })
  // A list scrolling and the keyboard moving (the visible viewport resizing) during a move: counted,
  // and marked once per burst so the longest gap can name them.
  document.addEventListener('scroll', (e) => {
    changed()
    if (!moving) return
    const now = clock()
    moving.scrolled++
    if (now - moving.lastScroll > 100) moving.marks.push([now, `scroll ${nameOf(e.target instanceof Element ? e.target : null)}`])
    moving.lastScroll = now
    const drawn = moving.frames.length
    for (const f of moving.feel) if (f.scroll === e.target && drawn - (f.to ?? drawn) <= PAUSE) f.to = drawn
  }, { capture: true, passive: true })
  window.visualViewport?.addEventListener('resize', () => {
    changed()
    if (!moving) return
    moving.keyboard++
    moving.marks.push([clock(), 'keyboard'])
  })
  document.addEventListener('touchcancel', lift, { capture: true, passive: true })
  // The last touch, press, key or wheel, which a gesture marked without one is timed from.
  const input = (e: Event) => void (touched = e.timeStamp)
  for (const type of ['pointerdown', 'pointerup', 'touchstart', 'touchend', 'keydown', 'wheel']) window.addEventListener(type, input, { capture: true, passive: true })
  window.addEventListener('click', () => moveStep('click'), { capture: true, passive: true })
  // Answers to the app's own requests: when each landed, by route shape.
  const fetch = window.fetch
  window.fetch = function (...args: Parameters<typeof window.fetch>) {
    const url = typeof args[0] === 'string' ? args[0] : args[0] instanceof URL ? args[0].href : args[0].url
    if (args[1]?.method === 'POST' && routeOf(url).endsWith('/messages')) sentAt = clock()
    const answer = fetch.apply(this, args)
    void answer.then(() => {
      if (!moving) return
      const route = routeOf(url)
      moving.fetched[route] = (moving.fetched[route] ?? 0) + 1
      moving.marks.push([clock(), `answer ${route}`])
    }, () => {})
    return answer
  }
}

// Feel, as he gets it on the phone itself: for each gesture of the kinds below, from the touch to the
// first frame painted after the page changed for it, and the frames lost while it moved (the move
// above that runs with it, at the screen's real rate). Kinds and numbers only, never what was
// touched. The last ones are kept here, a short ring, so that a "felt wrong" mark (telemetry.ts)
// can send the seconds before it; telemetry.ts also sends each one as it is done, while the
// owner's recording is on. Kinds:
//   mic-hold: a voice hold shows; mic-lock, mic-cancel: let go on the lock or on the bin;
//   drawer-open, drawer-close: the + drawer; press-sheet: a long press that opens a sheet;
//   sheet-open: a sheet shows; sheet-drag: a finger takes a sheet; list-scroll: his own scroll of
//   the chat starts; kb-dismiss-scroll: a drag of a list that sends the keyboard down, called as
//   mark('kb-dismiss-scroll', { at: e }) with the touch event that starts the drag.
export const GESTURE_KINDS = ['mic-hold', 'mic-lock', 'mic-cancel', 'drawer-open', 'drawer-close', 'kb-dismiss-scroll', 'press-sheet', 'sheet-open', 'sheet-drag', 'list-scroll'] as const
export type GestureKind = (typeof GESTURE_KINDS)[number]
/** One gesture as it felt. `at`: when the touch was, on the device's clock; `m`: the same on the
 *  page's steady clock. `ms`: from the touch to the first frame that showed a change (left out when
 *  nothing changed within a second). `lost`: the frames lost while it moved. */
export type GestureRecord = { kind: GestureKind; at: number; m: number; ms?: number; lost: number }
// The iPhone and iPad app's own moves (feature native-moves): it times the keyboard from its
// announcement until it is done and the page's top held still, and a touch from the first finger
// down to the last up, on the app's main thread against the screen, which this page cannot see. It
// tells the page once each is done (window event "vocorum:native-move"). They are kept here beside
// the page's own, a second source: what the page measured of the same touch stays as it is.
export const NATIVE_KINDS = ['native-keyboard', 'native-touch'] as const
export type NativeKind = (typeof NATIVE_KINDS)[number]
/** One move of the app's, as it told it. `ms`: how long it lasted; `frames`: the frames the app's
 *  display link gave; `late`: the gaps over a frame and a half; `longestMs`: the longest gap, never
 *  more than `ms`; `hz`: the screen's rate, and `held`, when that is well under what the screen can do, what
 *  iOS says holds it down. `at` and `m`: when it began, as a gesture's touch. */
export type NativeRecord = { kind: NativeKind; at: number; m: number; ms: number; frames: number; late: number; longestMs: number; hz: number; held?: Held }
export const HELD = ['saving', 'hot', 'warm', 'none'] as const
export type Held = (typeof HELD)[number]
// A sheet let go of (Sheet.tsx): what the page decided on as the touch ended, so that a sheet that
// stayed after a flick on a phone is read from the phone's own record and not from a film. Kept
// here beside the gestures and sent the same way: numbers and one word, never what was touched.
export const RELEASE_KINDS = ['sheet-release'] as const
export type ReleaseKind = (typeof RELEASE_KINDS)[number]
// What the sheet did: went away, went back to where it stood, settled at its half height or at its
// whole one. `cut`: the touch did not end with a lift (the system or another gesture took it), which
// sends the sheet back whatever its speed.
export const RELEASE_OUTCOMES = ['closed', 'back', 'half', 'full', 'cut'] as const
export type ReleaseOutcome = (typeof RELEASE_OUTCOMES)[number]
/** One sheet let go of. `dy`: how far it had followed the finger, px (down is more). `v`: the speed
 *  of the last move the page saw, px/ms (down is more), as measured; it counts as a throw only when
 *  `gap`, the ms from that move to the end of the touch, is under 100. `moves`: the moves of the
 *  finger the page saw. `out`: what the sheet did. `at` and `m`: when the touch ended. */
export type ReleaseRecord = { kind: ReleaseKind; at: number; m: number; dy: number; v: number; gap: number; moves: number; out: ReleaseOutcome }
// Jump to present, a second after his press: whether it did what it says, read from the phone itself and
// not from a film. Kept here beside the gestures and sent the same way.
export const LANDING = ['jump-landing'] as const
export const LANDING_OUTCOMES = ['end', 'his', 'moved', 'rows', 'jump'] as const
/** `left`: the px the list still is from its end. `out`: the list is kept at its end, or what has let go of
 *  it since the press: his own hand, a move with no hand of his behind it, rows put in or a page on its way, a jump. `at` and `m`: when it was read. */
export type LandingRecord = { kind: (typeof LANDING)[number]; at: number; m: number; left: number; out: (typeof LANDING_OUTCOMES)[number] }
export type FeltRecord = GestureRecord | NativeRecord | ReleaseRecord | LandingRecord
// `scroll`: the list a scroll moves. `to`: how many frames were painted when it last moved.
type Feel = { kind: GestureKind; start: number; at: number; ms?: number; lost?: number; waiting: boolean; done: boolean; scroll?: EventTarget; to?: number }
// Frames without a move of its list that end a scroll. In frames, not ms: a page that hangs in the middle of one paints none.
const PAUSE = 12

const FELT_KEPT = 60
// A gesture marked without its touch is timed from the last one, if it was this recent (a long
// press waits 500 ms under a finger that is still down).
const TOUCH_MS = 1500
// How long a gesture waits for its first change, and how long its move is watched at least.
const CHANGE_MS = 1000
const WATCH_MS = 300
const felt: FeltRecord[] = []
const feelers = new Set<(r: FeltRecord) => void>()
let touched = -1e9
let awaiting: Feel[] = []
let changes: MutationObserver | null = null

function settle(f: Feel) {
  if (f.done || f.waiting || f.lost === undefined) return
  f.done = true
  // A scroll that never moved its list was a tap, not a scroll.
  if (f.scroll && f.ms === undefined) return
  kept({ kind: f.kind, at: f.at, m: Math.round(f.start), ...(f.ms !== undefined && { ms: Math.round(f.ms) }), lost: f.lost })
}

function kept(r: FeltRecord) {
  felt.push(r)
  if (felt.length > FELT_KEPT) felt.splice(0, felt.length - FELT_KEPT)
  for (const fn of feelers) fn(r)
}

/** A move the app timed (NativeRecord), from the event's detail: numbers and one word of HELD, or nothing when one is not a number it could have measured. */
export function nativeMove(detail: unknown) {
  if (!detail || typeof detail !== 'object') return
  const d = detail as Record<string, unknown>
  const kind = d['kind'] === 'keyboard' ? 'native-keyboard' : d['kind'] === 'touch' ? 'native-touch' : null
  const count = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null)
  const ms = count(d['ms']), frames = count(d['frames']), late = count(d['late']), longest = count(d['longestMs']), hz = count(d['hz'])
  if (!kind || ms === null || frames === null || late === null || longest === null || hz === null || hz === 0) return
  const held = HELD.find((word) => word === d['held'])
  // A move that began before the page loaded (the keyboard rising as the app opens) is put at its load.
  const now = clock()
  kept({ kind, at: Math.round(Date.now() - ms), m: Math.max(0, Math.round(now - ms)), ms: Math.round(ms), frames: Math.round(frames), late: Math.round(late), longestMs: Math.round(Math.min(longest, ms)), hz: Math.round(hz * 10) / 10, ...(held && { held }) })
}
if (typeof window !== 'undefined') window.addEventListener('vocorum:native-move', (e) => nativeMove((e as CustomEvent).detail))

/** A sheet was let go of (ReleaseRecord): kept as it was measured, rounded; a number that is not one is 0. */
export function released(r: { dy: number; v: number; gap: number; moves: number; out: ReleaseOutcome }) {
  const n = (value: number) => (Number.isFinite(value) ? value : 0)
  kept({ kind: 'sheet-release', at: Date.now(), m: Math.max(0, Math.round(clock())), dy: Math.round(n(r.dy)), v: Math.round(n(r.v) * 1000) / 1000, gap: Math.max(0, Math.round(n(r.gap))), moves: Math.max(0, Math.round(n(r.moves))), out: r.out })
}

/** Jump to present, a second on (LandingRecord). */
export function landed(left: number, out: LandingRecord['out']) {
  kept({ kind: 'jump-landing', at: Date.now(), m: Math.max(0, Math.round(clock())), left: Math.round(left), out })
}

// The first frame after a change: what was changed is drawn in it.
function drawnNext(list: Feel[]) {
  requestAnimationFrame(() => {
    const now = clock()
    for (const f of list) {
      if (!f.waiting) continue
      f.waiting = false
      f.ms = Math.max(0, now - f.start)
      settle(f)
    }
  })
}

/** The page changed (its tree, a scroll, the keyboard, an animation): gestures waiting for a change have it. */
function changed() {
  if (!awaiting.length) return
  const now = awaiting
  awaiting = []
  changes?.disconnect()
  drawnNext(now)
}

/**
 * A gesture of his, timed: from its touch to the first frame that shows a change, and the frames
 * lost while it moves. `at`: the event of the touch (its time is the touch's); without it, the last
 * touch, press, key or wheel. `shown`: what it changes is in the page already, so the next frame
 * shows it. `scrolls`: a list it scrolls, whose own scroll is the change; a list that does not
 * scroll gives no record.
 */
export function mark(kind: GestureKind, { at, shown, scrolls }: { at?: { timeStamp: number }; shown?: boolean; scrolls?: EventTarget } = {}) {
  if (typeof requestAnimationFrame === 'undefined' || typeof document === 'undefined') return
  const now = clock()
  const start = at ? at.timeStamp : now - touched <= TOUCH_MS ? touched : now
  // What this gesture sets off (a sheet that a long press opens) is timed from the same touch.
  touched = start
  const f: Feel = { kind, start, at: Math.round(Date.now() - (now - start)), waiting: true, done: false, scroll: scrolls }
  if (scrolls) {
    const off = listen(scrolls, 'scroll', () => {
      off()
      drawnNext([f])
    }, { passive: true })
    window.setTimeout(() => {
      off()
      if (f.ms === undefined && f.waiting) {
        f.waiting = false
        settle(f)
      }
    }, CHANGE_MS)
  } else {
    awaiting.push(f)
    if (shown) changed()
    else {
      changes ??= new MutationObserver(changed)
      changes.observe(document.documentElement, { subtree: true, childList: true, attributes: true, characterData: true })
      window.setTimeout(() => {
        if (!f.waiting) return
        awaiting = awaiting.filter((x) => x !== f)
        if (!awaiting.length) changes?.disconnect()
        f.waiting = false
        settle(f)
      }, CHANGE_MS)
    }
  }
  startMotion(kind, WATCH_MS)
  moving!.feel.push(f)
}

/** His own scroll of a list, from its start: the first move of a finger on it, or a wheel after a pause. Returns what stops it. */
export function ownScroll(list: EventTarget | null, kind: GestureKind) {
  if (!list) return undefined
  let moved = true
  let wheeled = -1e9
  const offs = [
    listen(list, 'touchstart', () => void (moved = false), { passive: true }),
    listen(list, 'touchmove', (e) => {
      if (moved) return
      moved = true
      mark(kind, { at: e, scrolls: list })
    }, { passive: true }),
    listen(list, 'wheel', (e) => {
      if (e.timeStamp - wheeled > 200) mark(kind, { at: e, scrolls: list })
      wheeled = e.timeStamp
    }, { passive: true }),
  ]
  return () => offs.forEach((off) => off())
}

/** Told each gesture, and each move of the app's, as it is done. Returns what stops it. */
export function onFeel(fn: (r: FeltRecord) => void) {
  feelers.add(fn)
  return () => void feelers.delete(fn)
}

/** The gestures whose touch was in the last `ms`, oldest first. */
// By each record's own `m` (this clock), not its wall `at`: a stepped wall clock moved the window.
export const feltSince = (ms: number) => felt.filter((r) => r.m >= clock() - ms)

// Typing: each change to a text box, from the input event to the frame that shows it, and the
// script before that frame. WebKit has no Event Timing API, so the page times it itself. Kept as
// counts by how long it took, the parts drawn per keystroke, and the hub events that landed while
// the box was being typed into: names and numbers only, never the text.
const keys = { n: 0, ms: 0, script: 0, max: 0, slow: 0, over: { 8: 0, 16: 0, 33: 0, 50: 0, 100: 0 } as Record<number, number>, drawn: {} as Record<string, number>, events: {} as Record<string, number> }
let typingUntil = 0
const keyLog = () => ({ n: keys.n, ms: Math.round(keys.ms), script: Math.round(keys.script), max: Math.round(keys.max), slow: keys.slow, over: keys.over, drawnPerKey: Object.fromEntries(Object.entries(keys.drawn).map(([k, v]) => [k, keys.n ? Math.round((v / keys.n) * 100) / 100 : 0])), eventsWhileTyping: keys.events })
const countWhileTyping = (type: string) => {
  if (clock() < typingUntil) keys.events[type] = (keys.events[type] ?? 0) + 1
}

if (typeof document !== 'undefined' && typeof requestAnimationFrame !== 'undefined') {
  window.addEventListener('keydown', (e) => {
    presses.push({ at: e.timeStamp })
    if (presses.length > 20) presses.shift()
  }, { capture: true, passive: true })
  document.addEventListener('input', (e) => {
    const box = e.target
    if (!(box instanceof HTMLTextAreaElement || box instanceof HTMLInputElement || (box instanceof HTMLElement && box.isContentEditable))) return
    const start = clock()
    const press = presses.at(-1)
    if (press && press.input === undefined && start - press.at < 2000) press.input = start - press.at
    typingUntil = start + 2000
    const drawnBefore = { ...draws }
    let script = -1
    // The app's handlers and React's render run before the next task; the frame after shows the key.
    queueMicrotask(() => queueMicrotask(() => { script = clock() - start }))
    requestAnimationFrame(() => {
      const ms = clock() - start
      keys.n++
      keys.ms += ms
      keys.script += script < 0 ? ms : script
      if (ms > keys.max) keys.max = ms
      if (ms >= SLOW_MS) keys.slow++
      for (const limit of [8, 16, 33, 50, 100]) if (ms > limit) keys.over[limit] = (keys.over[limit] ?? 0) + 1
      for (const [part, n] of Object.entries(draws)) if (n !== (drawnBefore[part] ?? 0)) keys.drawn[part] = (keys.drawn[part] ?? 0) + n - (drawnBefore[part] ?? 0)
      dirty = true
    })
  }, true)
}
