// The source supplies the start; the hub supplies the observation time. Changing
// the device clock, navigating or remounting a row cannot change either of them.
type Timed = { runStartedAt?: number | null; activity?: { quietAt?: number } }
// held: its computer is silent (hub: thread-activity.ts), so the time stands where it was last sure.
let samples = new WeakMap<Timed, { age: number; received: number; held?: true }>()

export function sampleRun<T extends Timed>(s: T, serverTime: unknown): T {
  const start = s.runStartedAt
  if (
    typeof start === 'number' &&
    Number.isSafeInteger(start) &&
    start > 0 &&
    typeof serverTime === 'number' &&
    Number.isSafeInteger(serverTime) &&
    serverTime >= start
  ) {
    const quiet = s.activity?.quietAt
    samples.set(s, quiet === undefined ? { age: serverTime - start, received: performance.now() } : { age: Math.max(0, Math.min(quiet, serverTime) - start), received: 0, held: true })
  } else samples.delete(s)
  return s
}

export function elapsedRun(s: Timed | undefined) {
  return s?.runStartedAt == null ? null : lastRun(s)
}

/** The same, also of a run nobody vouches for since the hub is away (`runWas`): for what goes on saying that it works. */
export function lastRun(s: Timed | undefined) {
  const sample = s && samples.get(s)
  return sample ? sample.held ? sample.age : sample.age + Math.max(0, performance.now() - sample.received) : null
}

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
