// What differs between two answers to the same question, as text: the hub makes it (http.ts), the page puts the new one
// together from the one it has (web/src/api.ts). Lists of the hub mostly change in a few places, or gain some rows.
//
// Both sides cut the old text at the same places, so a stretch of it is named by its first piece and how many. A page and a
// hub are not always of one version: cut in another way, it is another number in `x-vocorum-changes`.
export const CUT = '1'

/** In letters: a longer answer is kept by neither side, and comes whole. */
export const LONGEST = 400_000

/** In turn: `[from, count]` pieces of the old text, or new text. */
export type Changes = Array<string | [from: number, count: number]>

// After every comma: a value, or a row. The comma goes with what stands before it.
const pieces = (text: string) => text.match(/[^,]*,?/g)!
/** So many pieces have to agree before a stretch counts: a single one (`"type":0,`) stands everywhere. */
const RUN = 4

export function changesOf(before: string, now: string): Changes {
  const old = pieces(before), next = pieces(now), at = new Map<string, number>()
  const key = (list: string[], i: number) => list.slice(i, i + RUN).join('')
  for (let i = 0; i + RUN <= old.length; i++) { const k = key(old, i); if (!at.has(k)) at.set(k, i) }
  const out: Changes = []
  let fresh = '', behind = 0
  const say = () => { if (fresh) out.push(fresh); fresh = '' }
  for (let i = 0; i < next.length;) {
    // What followed the last stretch comes first: rows that look alike keep their order.
    const from = next[i] === old[behind] && key(next, i) === key(old, behind) ? behind : i + RUN <= next.length ? at.get(key(next, i)) : undefined
    if (from === undefined) { fresh += next[i++]; continue }
    let count = 0
    while (i + count < next.length && from + count < old.length && next[i + count] === old[from + count]) count++
    say()
    out.push([from, count])
    i += count
    behind = from + count
  }
  say()
  return out
}

export function withChanges(before: string, changes: Changes): string {
  const old = pieces(before)
  return changes.map((one) => (typeof one === 'string' ? one : old.slice(one[0], one[0] + one[1]).join(''))).join('')
}
