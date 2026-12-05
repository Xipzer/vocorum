// The stall log: how long the page stayed busy after each hub event, by event type, and how
// long each key, click and newly opened chat took to show. A chat app should spend well under
// a frame on an event; anything of 50 ms or more is a stall someone can feel. This keeps the
// evidence on the device so a stall can be traced to its cause instead of guessed at. It holds
// event names, durations and sizes only: no message text, no keys, no ids. Read it with
// `perfLog()` in the console or `localStorage.perf`.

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
let first: { type: string; start: number; script?: number } | null = null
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
if (typeof PerformanceObserver !== 'undefined' && PerformanceObserver.supportedEntryTypes?.includes('event'))
  new PerformanceObserver((list) => {
    for (const e of list.getEntries() as PerformanceEventTiming[]) if (e.name === 'keydown' || e.name === 'click') timed(e.name, e.duration, e.processingEnd - e.processingStart)
  }).observe({ type: 'event', durationThreshold: 16, buffered: true } as PerformanceObserverInit)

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
 * Called when an event's store update is done. React renders it in a microtask queued during
 * that update, so a microtask queued now runs once the render is committed: the gap is the
 * script time alone. The task-to-task time above also counts layout and paint, and any
 * delay the browser adds to a hidden window's tasks, which is not work at all.
 */
export function eventSettled() {
  const timing = first
  if (!timing || timing.script !== undefined) return
  timing.script = -1
  queueMicrotask(() => {
    timing.script = clock() - timing.start
  })
}

/** Called as each hub event is applied. Events applied in one task are timed together under the first. */
export function eventApplied(type: string) {
  if (!port) return
  batch++
  if (first) return
  first = { type, start: clock() }
  port.port2.postMessage(0)
}

function save() {
  if (!dirty) return
  dirty = false
  const rounded = Object.fromEntries(Object.entries(totals).map(([type, t]) => [type, { n: t.n, ms: Math.round(t.ms), script: Math.round(t.script), max: Math.round(t.max), slow: t.slow }]))
  try {
    const parts = Object.fromEntries(Object.entries(renders).map(([id, r]) => [id, { n: r.n, ms: Math.round(r.ms), max: Math.round(r.max) }]))
    localStorage.setItem('perf', JSON.stringify({ since, saved: Date.now(), slowMs: SLOW_MS, totals: rounded, draws, renders: parts, slow }))
  } catch {
    // Storage full or unavailable: the log is a diagnostic, never a reason to fail.
  }
}

// Saved every five minutes, and as the page is hidden or closed. WebKit's apps keep local
// storage in a write-ahead file they do not fold back while running: saved every 15 s, the log
// grew it by about 470 MB a day on his Mac.
if (port && typeof window !== 'undefined') {
  window.setInterval(save, 300_000)
  window.addEventListener('pagehide', save)
  document.addEventListener('visibilitychange', () => { if (document.hidden) save() })
}

/** For tests and the console (`perfLog()`). */
export const perfLog = () => ({ since, totals, draws, slow })
if (typeof window !== 'undefined') Object.assign(window, { perfLog })

/** For tests: resolves when the event being timed has been measured (its next task ran). */
export const measured = () => new Promise<void>((resolve) => (first ? closed.push(resolve) : resolve()))

/** For tests: measure with this clock instead of the page's. */
export function useClock(now: () => number) {
  clock = now
}
