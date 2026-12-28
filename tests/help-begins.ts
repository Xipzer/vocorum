// When each step of a topic begins in its film.
import { pieces } from '../src/help/topics.ts'

export type Said = { at: number; text: string; names: string[] }

/** The steps of the walk are more and shorter, or say two at once: each goes to the words it shares most with. What the walk says nothing of
 *  has its share of the time from the last word on the one before it, so that every step is lit, one after the other. */
export function beginsOf(steps: string[], walk: Said[], seconds: number): number[] {
  const words = (s: string) => new Set(s.toLowerCase().match(/[a-z’]{4,}/g) ?? []), named = steps.map((s) => pieces(s).flatMap((x) => ('name' in x ? [x.name] : [])))
  const alike = walk.map((w) => steps.map((s, i) => [...words(w.text)].filter((x) => words(s).has(x)).length + 2 * w.names.filter((n) => named[i]!.includes(n)).length))
  let best = -1, way: number[] = []
  const go = (n: number, taken: number[], score: number) => {
    if (n === walk.length) { const all = score + 1.5 * new Set(taken).size; if (all > best) { best = all; way = taken } return }
    for (let i = taken.at(-1) ?? 0; i < steps.length; i++) go(n + 1, [...taken, i], score + alike[n]![i]!)
  }
  go(0, [], 0)
  const known = [...new Set(way)].map((step) => ({ step, at: walk[way.indexOf(step)]!.at, last: walk[way.lastIndexOf(step)]!.at }))
  // The film begins with the first of them, also where the walk goes in further on.
  if (known[0]!.step) known.splice(0, 1, { step: 0, at: known[0]!.at, last: known[0]!.at })
  known.push({ step: steps.length, at: seconds, last: seconds })
  return steps.map((_, i) => {
    const n = known.findLastIndex((k) => k.step <= i), a = known[n]!, b = known[n + 1]!
    return Number((i === a.step ? a.at : a.last + (b.at - a.last) * (i - a.step) / (b.step - a.step)).toFixed(2))
  })
}
