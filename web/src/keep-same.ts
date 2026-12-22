// The hub's answer read again (a reconnect, the second read of a start) says mostly what is already
// here, in new objects: every row then counts as changed and every list is drawn again. This gives
// back the object already held for each part that says the same, down to the row, so only what did
// change is new. Neither side is written into: both may be the base of a later read (state-reader.ts).
type Fields = Record<string, unknown>
const isRow = (v: unknown): v is { id: string } => v !== null && typeof v === 'object' && typeof (v as Fields)['id'] === 'string'

export function keepSame<T>(held: T, read: T): T {
  if (held === read || !held || !read || typeof held !== 'object' || typeof read !== 'object') return read
  if (Array.isArray(held) !== Array.isArray(read)) return read
  if (Array.isArray(held) && Array.isArray(read)) {
    let same = held.length === read.length
    // In their old places as a rule; looked up by id only once one is not.
    let byId: Map<string, unknown> | undefined
    const list = read.map((row: unknown, i) => {
      let before: unknown = held[i]
      if (isRow(row) && !(isRow(before) && before.id === row.id)) {
        byId ??= new Map(held.filter(isRow).map((r) => [r.id, r]))
        before = byId.get(row.id)
      }
      const kept = keepSame(before, row)
      if (kept !== held[i]) same = false
      return kept
    })
    return (same ? held : list) as T
  }
  const was = held as Fields, now = read as Fields
  const keys = Object.keys(now)
  let same = Object.keys(was).length === keys.length
  let out: Fields | undefined
  for (const key of keys) {
    const kept = keepSame(was[key], now[key])
    if (kept !== was[key] || !Object.hasOwn(was, key)) same = false
    if (kept !== now[key]) (out ??= { ...now })[key] = kept
  }
  return (same ? held : out ?? read) as T
}
