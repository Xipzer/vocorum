// How fast the app was on each of his devices (docs/telemetry.md, "The speed"): of each kind of wait the middle one and
// the slowest tenth. Which events are a wait, and which only look like one, is said here once.

import type { SpeedCount, SpeedId, SpeedRow } from './telemetry-timeline-types.ts'
import type { TelemetryEvent } from './telemetry.ts'

export const SPEED_FEATURE = 'telemetry-speed'
/** The days it speaks of, and as many before them to compare with. */
export const SPEED_DAYS = 7
/** Of fewer nothing can be said. */
export const SPEED_LEAST = 30
/** A wait that was cured is no longer one: a row speaks of the last two days, and goes further back only up to so many. */
export const SPEED_FRESH = 2
const LATEST = 100

type Ev = Omit<TelemetryEvent, 'k'> & { k: string; session: string }
export type Samples = { times: Partial<Record<SpeedId, number[]>>; counts: Partial<Record<SpeedCount, number>> }

const OPENED: Record<string, SpeedId> = { here: 'open-here', kept: 'open-kept', hub: 'open-hub' }
const STARTED: Record<string, SpeedId> = { kept: 'start-kept', hub: 'start-hub' }

/** What one file holds of them. Batches marked as felt wrong repeat events, and are not to be among these. */
export function samplesOf(events: Ev[]): Samples {
  const times: Samples['times'] = {}, counts: Samples['counts'] = {}
  const add = (id: SpeedId | undefined, ms: number | undefined) => { if (id && ms !== undefined) (times[id] ??= []).push(ms) }
  const count = (id: SpeedCount) => { counts[id] = (counts[id] ?? 0) + 1 }
  // A sheet that a long press opens is timed from the press: its half second is the finger's own.
  const held = new Set(events.filter((e) => e.k === 'press-sheet').map((e) => `${e.session} ${e.m}`))
  for (const e of events) switch (e.k) {
    case 'chat-open': if (e.s === 'left') count('left'); else add(OPENED[e.s ?? ''], e.ms); break
    case 'app-start': add(STARTED[e.s ?? ''], e.ms); break
    // Without `wait` the list did not move: it was at its end.
    case 'touch-stroke': add('list', e.wait); break
    case 'wheel-stroke': add('wheel', e.wait); break
    case 'native-touch': add('touch', e.longestMs); break
    case 'native-keyboard': add('keyboard', e.longestMs); break
    case 'sheet-open': if (!held.has(`${e.session} ${e.m}`)) add('sheet', e.ms); break
    case 'drawer-open': add('drawer', e.ms); break
    case 'mic-live': add('mic', e.ms); break
    case 'history-wait': count('older'); break
    case 'load-wait': count('retried'); break
    case 'load-error': count('failed'); break
    case 'fault': count('broken')
  }
  return { times, counts }
}

const ORDER: SpeedId[] = ['open-here', 'open-kept', 'open-hub', 'start-kept', 'start-hub', 'list', 'wheel', 'touch', 'keyboard', 'sheet', 'drawer', 'mic']
const middle = (sorted: number[]) => sorted[Math.floor((sorted.length - 1) / 2)]!

/** `now`: the days it speaks of, `before`: those they are compared with; each from the oldest on. */
export function speedRows(now: Array<Samples & { fresh: boolean }>, before: Samples[]): SpeedRow[] {
  return ORDER.flatMap((id): SpeedRow[] => {
    const all = now.flatMap((s) => s.times[id] ?? []), fresh = now.reduce((n, s) => n + (s.fresh ? (s.times[id]?.length ?? 0) : 0), 0)
    const from = Math.max(0, all.length - Math.max(LATEST, fresh)), sorted = all.slice(from).sort((a, b) => a - b), n = sorted.length
    if (!n) return []
    if (n < SPEED_LEAST) return [{ id, n }]
    const was = [...before.flatMap((s) => s.times[id] ?? []), ...all.slice(0, from)].sort((a, b) => a - b)
    return [{ id, n, mid: Math.round(middle(sorted)), tenth: Math.round(sorted[Math.ceil(n * 0.9) - 1]!), ...(was.length >= SPEED_LEAST && { was: Math.round(middle(was)) }) }]
  })
}
export function speedCounts(now: Samples[]) {
  const out: Samples['counts'] = {}
  for (const { counts } of now) for (const [id, n] of Object.entries(counts) as Array<[SpeedCount, number]>) out[id] = (out[id] ?? 0) + n
  return out
}
