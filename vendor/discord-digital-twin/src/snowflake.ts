// Discord snowflake ID generator.
// Snowflakes encode a timestamp (ms since Discord epoch 2015-01-01),
// worker ID, process ID, and a 12-bit increment counter.
// We use worker=0, process=0 since this is a single-process test server.

const DISCORD_EPOCH = 1420070400000n
let increment = 0n

export function snowflakeDate(id: string): Date {
  return new Date(Number((BigInt(id) >> 22n) + DISCORD_EPOCH))
}

export function generateSnowflake(): string {
  const timestamp = BigInt(Date.now()) - DISCORD_EPOCH
  const id = (timestamp << 22n) | (0n << 17n) | (0n << 12n) | increment
  increment = (increment + 1n) & 0xfffn
  return id.toString()
}

// The order of two snowflakes as numbers, without parsing them: the longer one is the larger,
// and equal lengths compare as text. Ids are never compared as text alone: they have 18
// digits until July 2022 and 19 since, and as text "1…" (19 digits) sorts below "9…" (18).
export function compareSnowflakes(a: string, b: string): number {
  return a.length - b.length || (a < b ? -1 : a > b ? 1 : 0)
}

// The same order in SQL, for two column or parameter expressions: true when `a` is the newer.
export const sqlSnowflakeNewer = (a: string, b: string) => `(length(${a}) > length(${b}) OR (length(${a}) = length(${b}) AND ${a} > ${b}))`
