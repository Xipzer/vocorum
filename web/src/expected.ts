// How long a thing has run and of how long, in one way of writing for every place: "5 / ~8 mins" (RunTime in Tally.tsx).

/** From when to when a thing goes on, by one clock. */
export type Ends = { from: number; to: number }

const SEC = 1000, MIN = 60 * SEC, HOUR = 60 * MIN, DAY = 24 * HOUR
const SECS = { ms: SEC, short: 'sec', long: 'second' }, MINS = { ms: MIN, short: 'min', long: 'minute' }, HOURS = { ms: HOUR, short: 'hr', long: 'hour' }, DAYS = { ms: DAY, short: 'day', long: 'day' }
const unitOf = (ms: number) => (ms < MIN ? SECS : ms < HOUR ? MINS : ms < 2 * DAY ? HOURS : DAYS)
const count = (n: number, name: string) => `${n} ${name}${n === 1 ? '' : 's'}`

// What is only about known is said the coarser the longer it is.
const step = (ms: number) => (ms < MIN ? 10 * SEC : ms < 10 * MIN ? MIN : ms < HOUR ? 5 * MIN : ms < 36 * HOUR ? HOUR : DAY)
const about = (ms: number) => Math.max(10 * SEC, Math.round(ms / step(ms)) * step(ms))
/** What is said of a pace moves only once it is off by more than a step: until then the end told before stands. */
export function steadyEnds(now: Ends, was: Ends | null): Ends {
  if (was?.from !== now.from) return now
  const said = about(was.to - was.from), whole = now.to - now.from
  return whole < said - step(said - 1) || whole > said + step(said) ? now : was
}

// What has gone by is said in full ones, under a minute in tens: a number that changes every second is watched, not read.
const tick = (ms: number) => (ms < MIN ? 10 * SEC : unitOf(ms).ms)

/** `whole`: how long it is expected to take, where that is known. As it begins only that is said, and from double of it on
 *  only what is true. */
export function ranFor(ms: number, whole = 0): { text: string; spoken: string; expected: boolean } {
  const gone = Math.max(tick(ms), Math.floor(ms / tick(ms)) * tick(ms)), all = whole > 0 ? about(whole) : 0
  const unit = unitOf(gone), n = gone / unit.ms, per = unitOf(all), of = all / per.ms
  if (!all || ms >= 2 * all) return { text: count(n, unit.short), spoken: `Running for ${count(n, unit.long)}`, expected: false }
  if (ms < (all < MIN ? 10 * SEC : MIN)) return { text: `~${count(of, per.short)}`, spoken: `About ${count(of, per.long)} expected`, expected: true }
  return {
    text: `${unit === per ? n : count(n, unit.short)} / ~${count(of, per.short)}`,
    spoken: `Running for ${count(n, unit.long)}, about ${unit === per ? of : count(of, per.long)} ${gone > all ? 'were ' : ''}expected`,
    expected: true,
  }
}
/** How long it will have run when that is said in other words. */
export function saysNext(ms: number, whole = 0): number {
  const next = (Math.floor(ms / tick(ms)) + 1) * tick(ms), drops = whole > 0 ? 2 * about(whole) : 0
  return drops > ms ? Math.min(next, drops) : next
}
