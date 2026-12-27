// How long a thing has run and of how long, in one way of writing for every place: "5 / ~8 mins" (RunTime in Tally.tsx). Any other
// length of time takes its unit and its number from here. How long ago something was is said in time-format.ts.
import { about } from '../../src/ends.ts'

const SEC = 1000, MIN = 60 * SEC, HOUR = 60 * MIN, DAY = 24 * HOUR
const SECS = { ms: SEC, short: 'sec', long: 'second' }, MINS = { ms: MIN, short: 'min', long: 'minute' }, HOURS = { ms: HOUR, short: 'hr', long: 'hour' }, DAYS = { ms: DAY, short: 'day', long: 'day' }
const unitOf = (ms: number) => (ms < MIN ? SECS : ms < HOUR ? MINS : ms < 2 * DAY ? HOURS : DAYS)
const count = (n: number, name: string) => `${n} ${name}${n === 1 ? '' : 's'}`

// What has gone by is said in full ones, under a minute in tens: a number that changes every second is watched, not read.
const tick = (ms: number) => (ms < MIN ? 10 * SEC : unitOf(ms).ms)
const full = (ms: number) => Math.max(tick(ms), Math.floor(ms / tick(ms)) * tick(ms))

/** A length in a sentence, in one unit: "10 seconds", "20 minutes", "5 hours", "4 days". */
export function lasted(ms: number) {
  const gone = full(ms), unit = unitOf(gone)
  return count(gone / unit.ms, unit.long)
}

/** `whole`: how long it is expected to take, where that is known. As it begins only that is said, and from double of it on
 *  only what is true. */
export function ranFor(ms: number, whole = 0): { text: string; spoken: string; expected: boolean } {
  const gone = full(ms), all = whole > 0 ? about(whole) : 0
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
