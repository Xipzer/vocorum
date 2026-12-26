import { useCallback, useMemo, useSyncExternalStore } from 'react'
import type { SessionSummary } from './api.ts'
import { ranFor, saysNext } from './expected.ts'
import { elapsedRun } from './run-clock.ts'

// One timer for all mounted message ages. Only the rows crossing a minute,
// hour or day boundary need a new label. Catch up after backgrounding.
const minute = 60_000, hour = 60 * minute, day = 24 * hour
const rows = new Map<() => void, { turns: (now: number) => number; due: number }>()
let timer: number | undefined
let next = Infinity

function boundary(at: number, now: number) {
  const age = Math.max(0, now - at)
  const step = age < hour ? minute : age < day ? hour : day
  return at + (Math.floor(age / step) + 1) * step
}

function schedule(due: number) {
  if (due >= next || document.hidden) return
  next = due
  window.clearTimeout(timer)
  timer = window.setTimeout(refresh, Math.min(day, due - Date.now()))
}

function refresh(resume?: Event) {
  window.clearTimeout(timer)
  next = Infinity
  if (document.hidden) return
  const now = Date.now()
  let soonest = Infinity
  for (const [check, row] of rows) {
    if (resume || row.due <= now) {
      row.due = row.turns(now)
      check()
    }
    soonest = Math.min(soonest, row.due)
  }
  schedule(soonest)
}

/** `turns`: when it says something else, after a given moment. */
function watch(turns: (now: number) => number, check: () => void) {
  const due = turns(Date.now())
  rows.set(check, { turns, due })
  if (rows.size === 1) {
    document.addEventListener('visibilitychange', refresh)
    window.addEventListener('pageshow', refresh)
  }
  schedule(due)
  return () => {
    rows.delete(check)
    if (rows.size) return
    window.clearTimeout(timer)
    next = Infinity
    document.removeEventListener('visibilitychange', refresh)
    window.removeEventListener('pageshow', refresh)
  }
}

export function useMessageAge(time: number | string | undefined, format: (at: number) => string) {
  const at = typeof time === 'string' ? Date.parse(time) : time ?? NaN
  const subscribe = useCallback((check: () => void) => Number.isFinite(at) ? watch(now => boundary(at, now), check) : () => {}, [at])
  return useSyncExternalStore(subscribe, () => Number.isFinite(at) ? format(at) : '')
}

/** How long a thing has run, and of how long where `to` is known (expected.ts); empty where it is not told since when. */
export function useRan(from: number | undefined, to = 0) {
  const now = () => from === undefined ? { text: '', spoken: '', expected: false } : ranFor(Date.now() - from, to - from)
  const subscribe = useCallback((check: () => void) => from === undefined ? () => {} : watch(time => from + saysNext(time - from, to - from), check), [from, to])
  useSyncExternalStore(subscribe, () => now().text)
  return now()
}

/** An age beside a line, in one unit: "now", "4m", "3h", "2d". */
export function ageIn(ms: number) {
  const m = Math.floor(ms / minute)
  return m < 1 ? 'now' : m < 60 ? `${m}m` : m < 1440 ? `${Math.floor(m / 60)}h` : `${Math.floor(m / 1440)}d`
}

/** How long ago, in one unit: "just now", "4m ago", "3h ago", "2d ago". */
export function agoIn(ms: number) {
  const m = Math.floor(ms / minute)
  return m < 1 ? 'just now' : m < 60 ? `${m}m ago` : m < 1440 ? `${Math.floor(m / 60)}h ago` : `${Math.floor(m / 1440)}d ago`
}

// The card and the thread list share the same compact age and refresh boundaries.
export function useThreadAge(at: number | undefined) {
  return useMessageAge(at, time => agoIn(Date.now() - time))
}

/** How long a run has gone on, by the hub's clock (run-clock.ts); empty where it was never told. */
export function useRunAge(session: SessionSummary | undefined, format: (ms: number) => string) {
  const started = useMemo(() => {
    const run = elapsedRun(session)
    return run === null ? undefined : Date.now() - run
  }, [session])
  return useMessageAge(started, () => format(elapsedRun(session) ?? 0))
}
