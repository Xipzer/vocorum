// Discord snowflake ID generator.
// Snowflakes encode a timestamp (ms since Discord epoch 2015-01-01),
// worker ID, process ID, and a 12-bit increment counter.
// We use worker=0, process=0 since this is a single-process test server.

const DISCORD_EPOCH = 1420070400000n
const DAY = 86_400_000
let increment = 0n
// The clock of a computer can be set back: a restart before it has fetched the time, a sleep, another system on the same
// machine. What is said then still comes after what is there: ids never run backwards.
let newest = 0
let surely = 0
/** It is later than this for certain (ms), so a clock that says less is behind, however far. */
export function notBefore(at: number) {
  surely = at
}
/** The newest id there is, told at the start: every new one is larger, whatever the clock says. */
export function idsAfter(id: string | null) {
  newest = id === null ? 0 : snowflakeDate(id).getTime()
  // Its own time was noted a moment after its id was made.
  if (newest > Date.now()) newest += 1000
}

export function snowflakeDate(id: string): Date {
  return new Date(Number((BigInt(id) >> 22n) + DISCORD_EPOCH))
}

export function generateSnowflake(): string {
  const now = Date.now()
  // Behind, or out of numbers within one millisecond: the next one is taken.
  if (now > newest) newest = now
  else if (now < newest || increment === 0n) newest++
  const timestamp = BigInt(newest) - DISCORD_EPOCH
  const id = (timestamp << 22n) | (0n << 17n) | (0n << 12n) | increment
  increment = (increment + 1n) & 0xfffn
  return id.toString()
}

/** When a message with this id is said to be written: by the clock, but never before what stands above it. An id more
 *  than a day ahead goes on from a clock that was wrong, unless it is this one that is behind: the time shown is today's. */
export function timeOf(id: string): Date {
  const now = Date.now(), at = snowflakeDate(id).getTime()
  newest = Math.max(now, newest)
  return new Date(at > now && (at - now <= DAY || now < surely) ? at : now)
}

// The order of two snowflakes as numbers, without parsing them: the longer one is the larger,
// and equal lengths compare as text. Ids are never compared as text alone: they have 18
// digits until July 2022 and 19 since, and as text "1…" (19 digits) sorts below "9…" (18).
export function compareSnowflakes(a: string, b: string): number {
  return a.length - b.length || (a < b ? -1 : a > b ? 1 : 0)
}

// The same order in SQL, for two column or parameter expressions: true when `a` is the newer.
export const sqlSnowflakeNewer = (a: string, b: string) => `(length(${a}) > length(${b}) OR (length(${a}) = length(${b}) AND ${a} > ${b}))`
