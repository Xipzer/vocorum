import { numberText } from './time-format.ts'

// The lines of one or more logs as one list (Logs.tsx): joined over time, in the order they were written, and with
// what repeats folded to one row that says how often, since when and between what numbers.
export type LogLine = { at: number; level: 'info' | 'warn' | 'error'; text: string }
export type SourcedLine = LogLine & { source: string }
export type LogRow = { key: string; source: string; level: LogLine['level']; text: string; at: number; lines: SourcedLine[]; /** What differed between them, in words. */ range: string }

const same = (a: LogLine, b: LogLine) => a.at === b.at && a.level === b.level && a.text === b.text

/** What is held of a log and its newest lines as the machine sent them again: one list, `held` itself when nothing is new. A gap between the two starts over, so that no line seems to follow one it did not. */
export function joinLines<L extends LogLine>(held: L[], next: L[], keep = 1000): L[] {
  if (!held.length || !next.length) return next
  let from = -1
  for (let i = held.length - 1; i >= 0 && held[i]!.at >= next[0]!.at; i--) {
    if (same(held[i]!, next[0]!) && next.slice(0, held.length - i).every((line, n) => same(line, held[i + n]!))) from = i
  }
  if (from < 0) return next
  const added = next.slice(held.length - from)
  return added.length ? [...held, ...added].slice(-keep) : held
}

// A line without what changes from one time to the next: ids and numbers.
const ID = /\b(?=\w*\d)\w{10,}\b/g
const NUMBER = /\d+(?:[.,:]\d+)*/g
const shapes = new Map<string, string>()
export function shapeOf(text: string) {
  let shape = shapes.get(text)
  if (shape === undefined) {
    shape = text.replace(ID, '#').replace(NUMBER, '#')
    if (shapes.size > 5000) shapes.clear()
    shapes.set(text, shape)
  }
  return shape
}

// The one number that moved, with its unit, when only one did ("180 to 412 ms").
function rangeOf(lines: readonly LogLine[]): string {
  const all = lines.map((l) => l.text.match(NUMBER) ?? [])
  const moved = all[0]!.map((_, i) => i).filter((i) => all.some((n) => n[i] !== all[0]![i]))
  if (moved.length !== 1) return ''
  const values = all.map((n) => Number(n[moved[0]!]!.replace(/,/g, '')))
  if (values.some((n) => !Number.isFinite(n) || n > 1e9)) return ''
  const text = lines[0]!.text
  let at = -1
  for (const m of [...text.matchAll(NUMBER)].slice(moved[0]!, moved[0]! + 1)) at = m.index + m[0].length
  const unit = /^ ?(?:ms|s|min|h|KB|MB|GB|%)(?![\w])/.exec(text.slice(at))?.[0] ?? ''
  return `${numberText(Math.min(...values))} to ${numberText(Math.max(...values))}${unit}`
}

// A problem said this often or less in the lines held is news: what repeated before it stays apart from what repeats after it, so what led to it can still be read above it.
const NEWS = 2

/** In the order they were written; what a source keeps saying stands once, where it last said it. */
export function foldLines(lines: readonly SourcedLine[]): LogRow[] {
  const id = (l: SourcedLine) => `${l.source}\n${l.level}\n${shapeOf(l.text)}`
  const often = new Map<string, number>()
  for (const l of lines) often.set(id(l), (often.get(id(l)) ?? 0) + 1)
  const open = new Map<string, Map<string, SourcedLine[]>>(), folds: SourcedLine[][] = []
  for (const l of lines) {
    const of = open.get(l.source) ?? new Map<string, SourcedLine[]>()
    open.set(l.source, of)
    const key = id(l), last = of.get(key)
    if (last) { last.push(l); continue }
    if (often.get(key)! <= NEWS && l.level !== 'info') of.clear()
    const fold = [l]
    folds.push(fold)
    of.set(key, fold)
  }
  return folds
    .map((fold, i) => ({ fold, i, last: fold.at(-1)! }))
    .sort((a, b) => a.last.at - b.last.at || a.i - b.i)
    .map(({ fold, last }) => ({ key: `${last.source} ${fold[0]!.at} ${shapeOf(last.text)}`, source: last.source, level: last.level, text: last.text, at: last.at, lines: fold, range: fold.length > 1 ? rangeOf(fold) : '' }))
}

/** Several logs as one, by time; lines of one log keep their own order. */
export const mergeLogs = (logs: ReadonlyArray<{ machine: string; lines: LogLine[] | null }>): SourcedLine[] =>
  logs.flatMap((l) => (l.lines ?? []).map((line) => ({ ...line, source: l.machine }))).sort((a, b) => a.at - b.at)
