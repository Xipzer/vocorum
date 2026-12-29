import type { Ends } from '../../src/ends.ts'
import { hubNow } from './hub-clock.ts'

// The source supplies the start; the hub supplies the observation time. Changing
// the device clock, navigating or remounting a row cannot change either of them.
type Timed = { runStartedAt?: number | null; activity?: { quietAt?: number; endsAt?: number; endsFrom?: number } }
// held: its computer is silent (hub: thread-activity.ts), so the time stands where it was last sure.
type Sample = { age: number; received: number; held?: true }
type Told = Ends & { age: number; at: number }
let samples = new WeakMap<Timed, { run: Sample | undefined; ends: Told | undefined }>()

const time = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) > 0
/** `before`: the session as it was known until now. */
export function sampleRun<T extends Timed>(s: T, serverTime: unknown, before?: Timed): T {
  if (time(serverTime)) samples.set(s, { run: runOf(s, serverTime), ends: endsOf(s, serverTime, before) })
  else samples.delete(s)
  return s
}
function runOf(s: Timed, serverTime: number): Sample | undefined {
  const start = s.runStartedAt, quiet = s.activity?.quietAt
  if (!time(start) || serverTime < start) return undefined
  return quiet === undefined ? { age: serverTime - start, received: performance.now() } : { age: Math.max(0, Math.min(quiet, serverTime) - start), received: 0, held: true }
}

// Each answer is a moment more or less on its way: a time told once stands.
const MOMENT_MS = 10_000
export const sameMoment = (a: number | undefined, b: number | undefined) => a !== undefined && b !== undefined && Math.abs(a - b) < MOMENT_MS
// What goes on beside the agent and ends last. Both its times are by one clock, the hub's or its computer's, which may be
// wrong: how long it takes is read from the two alone, and how far it is as a run's time is, but never less than what passed
// since it was told here.
function endsOf(s: Timed, serverTime: number, before: Timed | undefined): Told | undefined {
  const { endsFrom, endsAt } = s.activity ?? {}
  if (!time(endsFrom) || !time(endsAt) || endsAt <= endsFrom) return undefined
  const at = performance.now(), was = before?.activity?.endsFrom === endsFrom ? samples.get(before!)?.ends : undefined
  const age = Math.max(0, serverTime - endsFrom, was ? was.age + at - was.at : 0), from = hubNow() - age, to = from + endsAt - endsFrom
  return was && sameMoment(was.from, from) && sameMoment(was.to, to) ? was : { from, to, age, at }
}
/** From when to when that goes on, by this device's clock. */
export const sampledEnds = (s: Timed | undefined): Ends | undefined => s && samples.get(s)?.ends

export function elapsedRun(s: Timed | undefined) {
  return s?.runStartedAt == null ? null : lastRun(s)
}

/** The same, also of a run nobody vouches for since the hub is away (`runWas`): for what goes on saying that it works. */
export function lastRun(s: Timed | undefined) {
  const sample = s && samples.get(s)?.run
  return sample ? sample.held ? sample.age : sample.age + Math.max(0, performance.now() - sample.received) : null
}

/** The hub has said how long it runs. */
export const hasRunClock = (s: Timed | undefined) => Boolean(s && samples.get(s)?.run)

/** A copy of a run's session keeps the run's clock. */
export function keepRunClock<T extends Timed>(copy: T, of: Timed): T {
  const sample = samples.get(of)
  if (sample) samples.set(copy, sample)
  return copy
}

/** `lost`: copies that say `runWas`, each with the session it was made of. */
export function forgetRunClocks(lost: [Timed, Timed][] = []) {
  const kept = lost.flatMap(([copy, of]) => { const sample = samples.get(of); return sample ? [[copy, sample] as const] : [] })
  samples = new WeakMap(kept)
}
