// The rows of the card on which an agent asks for keys (SecretAsk.tsx). What he puts in is kept in memory alone, so that it
// is still there when he comes back from the site he gets the next key from: never in a draft, a message or on this device.
import type { SecretAsk } from '../../src/secret-ask-types.ts'
import { known } from './known.ts'

export type AskRow = { asked: string | null; name: string; value: string; /** The one in his vault already, as it is. */ kept?: boolean }
export type AskForm = { rows: AskRow[]; machines: string[] }

/** What he had put in, for each card, until it is saved, dismissed or somebody else signs in. */
export const askForms = known<AskForm>(12)

// The agent asked again while he was at it: what he had put in goes to the same names on the new card, which can be there
// before the old one is told of it. For that thread and that computer alone, and once.
const again = known<AskForm>(4), told = new Set<() => void>()
const over = (thread: string, machine: string) => `${thread}:${machine.toLowerCase()}`
export function askedAgain(thread: string, ask: Pick<SecretAsk, 'id' | 'machine'>) {
  const form = askForms.get(ask.id)
  if (!form?.rows.some((r) => r.kept || r.value)) return
  again.set(over(thread, ask.machine), form, thread)
  for (const one of told) one()
}
export const onAskedAgain = (one: () => void) => { told.add(one); return () => { told.delete(one) } }
/** `form` with what he had put in before, where nothing stands yet; the same `form` when there is none of it. */
export function broughtOver(thread: string, ask: Pick<SecretAsk, 'machine'>, form: AskForm): AskForm {
  const key = over(thread, ask.machine), had = again.get(key)
  if (!had) return form
  again.drop(key)
  const row = (r: AskRow) => (r.kept || r.value ? undefined : had.rows.find((o) => o.asked === r.asked && (o.kept || o.value)))
  if (!form.rows.some(row)) return form
  return { rows: form.rows.map((r) => { const o = row(r); return o ? { ...o } : r }), machines: [...new Set([...form.machines, ...had.machines])] }
}

export const SECRET_NAME = /^[A-Z][A-Z0-9_]{0,63}$/
/** A name as it may be, while he types it. */
export const nameOf = (typed: string) => typed.toUpperCase().replace(/[^A-Z0-9_]/g, '_').slice(0, 64)

export const freshForm = (ask: SecretAsk): AskForm => ({ rows: ask.names.map((name) => ({ asked: name, name, value: '' })), machines: [ask.machine.toLowerCase()] })

// A line of an .env file, or as a site offers it to be copied: NAME=value, export NAME="value".
const LINE = /^\s*(?:export\s+|set\s+)?([A-Za-z_][A-Za-z0-9_]{0,63})\s*=\s*(\S.*?)\s*$/
const bare = (value: string) => /^(["'`])([^]*)\1$/.exec(value)?.[2] ?? value

/** What a paste into row `at` makes of the rows; null where the field takes it as it is. */
export function pasted(rows: AskRow[], at: number, text: string): AskRow[] | null {
  const lines = text.split(/\r?\n/).filter((line) => line.trim() && !/^\s*#/.test(line))
  const pairs = lines.map((line) => LINE.exec(line)).filter((m): m is RegExpExecArray => Boolean(m && !/^=+$/.test(m[2]!)))
  const known = (name: string) => rows.some((r) => r.name === name || r.asked === name)
  const put = (list: AskRow[], i: number, value: string) => list.map((r, j) => (j === i ? { ...r, value, kept: undefined } : r))
  // One line for this row: its value, whatever name stands before it there.
  if (lines.length === 1) {
    const pair = pairs[0], name = pair && nameOf(pair[1]!)
    if (!name || !(known(name) || name.includes('_'))) return null
    const own = rows.findIndex((r) => r.name === name || r.asked === name)
    return put(rows, own < 0 ? at : own, bare(pair[2]!))
  }
  if (!lines.length) return null
  // Several names: each to its row, and one that nobody asked for gets a row of its own.
  if (pairs.length === lines.length) {
    let next = rows
    for (const [, name, value] of pairs) {
      const own = next.findIndex((r) => r.name === nameOf(name!) || r.asked === nameOf(name!))
      next = own < 0 ? [...next, { asked: null, name: nameOf(name!), value: bare(value!) }] : put(next, own, bare(value!))
    }
    return next.slice(0, 24)
  }
  // A key of several lines (a certificate, an SSH key) stays whole: a field of one line would run them together.
  return put(rows, at, `${text.replace(/\r\n/g, '\n').trim()}\n`)
}

export const linesIn = (value: string) => value.split('\n').length - (value.endsWith('\n') ? 1 : 0)
