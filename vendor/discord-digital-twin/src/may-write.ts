// A server that another computer can take over from writes only while it may (the caller says when).
// Asked at each write and at its commit, not by a timer: a computer that slept wakes with its timers behind.

// Why it may not write right now, or null.
type Asked = () => string | null
let asked: Asked | null = null

export function writesOnlyWhile(ask: Asked | null) {
  asked = ask
}

export const writeRefused = (): string | null => asked?.() ?? null

export class NotInCharge extends Error {
  readonly status = 503
  readonly reason = 'not_in_charge'
}

const CHANGES = /\b(?:INSERT|UPDATE|DELETE|REPLACE)\b/i
const READS = /^\s*(?:SELECT|PRAGMA|EXPLAIN|BEGIN|ROLLBACK)\b/i
const WITH = /^\s*WITH\b/i
const writes = (sql: string) => !READS.test(sql) && (!WITH.test(sql) || CHANGES.test(sql))

// Before a statement runs. True when it writes: a transaction with one asks again before its COMMIT (mayCommit).
export function mayRun(sql: string): boolean {
  if (!asked || !writes(sql)) return false
  mayCommit()
  return true
}

export function mayCommit() {
  const why = writeRefused()
  if (why) throw new NotInCharge(why)
}
