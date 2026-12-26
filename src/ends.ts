// From when to when a thing goes on. Its end is worked out anew with every report; what is said of it stands until it is off
// by more than one would say of it. The app says it by the same steps (web/src/expected.ts).

/** Both by one clock. */
export type Ends = { from: number; to: number }

const SEC = 1000, MIN = 60 * SEC, HOUR = 60 * MIN, DAY = 24 * HOUR
// What is only about known is said the coarser the longer it is.
const step = (ms: number) => (ms < MIN ? 10 * SEC : ms < 10 * MIN ? MIN : ms < HOUR ? 5 * MIN : ms < 36 * HOUR ? HOUR : DAY)
export const about = (ms: number) => Math.max(10 * SEC, Math.round(ms / step(ms)) * step(ms))

/** What is said of a pace moves only once it is off by more than a step: until then the end told before stands. */
export function steadyEnds(now: Ends, was: Ends | null): Ends {
  if (was?.from !== now.from) return now
  const said = about(was.to - was.from), whole = now.to - now.from
  return whole < said - step(said - 1) || whole > said + step(said) ? now : was
}

/** Of a job card, at its pace; null where that is not known, or while it waits for its turn. */
export const jobEnds = (job: { state: string; waiting?: boolean; started_at: number; ends_at?: number } | undefined): Ends | null =>
  job?.ends_at !== undefined && job.state === 'running' && !job.waiting ? { from: job.started_at, to: job.ends_at } : null

/** What of these ends last, whole: its two times are by its own clock. */
export const lastEnds = (all: Array<Ends | null>) => all.reduce((last, one) => (one && !(last && last.to >= one.to) ? one : last), null)
