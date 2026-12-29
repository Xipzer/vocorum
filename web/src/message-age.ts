import { useCallback, useEffect, useMemo, useReducer, useSyncExternalStore } from 'react'
import type { SessionSummary } from './api.ts'
import { ranFor, saysNext } from './expected.ts'
import { hubNow } from './hub-clock.ts'
import { elapsedRun } from './run-clock.ts'
import { agoIn } from './time-format.ts'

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
  timer = window.setTimeout(refresh, Math.min(day, due - hubNow()))
}

function refresh(resume?: Event) {
  window.clearTimeout(timer)
  next = Infinity
  if (document.hidden) return
  const now = hubNow()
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
  const due = turns(hubNow())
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
  const now = () => from === undefined ? { text: '', spoken: '', expected: false } : ranFor(hubNow() - from, to - from)
  const subscribe = useCallback((check: () => void) => from === undefined ? () => {} : watch(time => from + saysNext(time - from, to - from), check), [from, to])
  useSyncExternalStore(subscribe, () => now().text)
  return now()
}

// The card and the thread list share the same compact age and refresh boundaries.
export function useThreadAge(at: number | undefined) {
  return useMessageAge(at, agoIn)
}

/** Draws again whenever one of these times is a whole minute more ago, and as one that is still to come has come: for a
 *  line that says several of them, in words of its own. */
export function useMinutes(...at: (number | undefined)[]) {
  const [, turn] = useReducer((n: number) => n + 1, 0), key = at.filter((time) => time && Number.isFinite(time)).join()
  useEffect(() => {
    if (!key) return
    const times = key.split(',').map(Number)
    return watch((now) => Math.min(...times.map((time) => (now < time ? time : time + (Math.floor((now - time) / minute) + 1) * minute))), turn)
  }, [key])
}

/** When a run began. */
export const useRunStart = (session: SessionSummary | undefined) => useMemo(() => {
  const run = elapsedRun(session)
  return run === null ? undefined : hubNow() - run
}, [session])

/** How long a run has gone on, by the hub's clock (run-clock.ts); empty where it was never told. */
export function useRunAge(session: SessionSummary | undefined, format: (ms: number) => string) {
  const started = useRunStart(session)
  return useMessageAge(started, () => format(elapsedRun(session) ?? 0))
}
