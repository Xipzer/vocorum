// Which slash commands a typed "/query" offers, best first, as Discord's list orders them: names
// that start with it, then names that contain it, then descriptions with a word that starts with
// it, then descriptions that contain it anywhere. Another word for a command counts as one its description
// begins with, and a name typed wrong only where nothing else fits. Within a rank the commands keep their order.

import { fit, nearly } from '../../src/finder.ts'

export type Matchable = { name: string; description: string }

const OTHER: Record<string, string> = {
  abort: 'quit kill end', 'new-session': 'reset', compact: 'clear shorten summary summarize summarise', fork: 'branch', 'run-shell-command': 'terminal',
  'upgrade-and-restart': 'update', 'context-usage': 'cost tokens', login: 'signin', 'model-variant': 'reasoning', remind: 'reminder', mute: 'silent silence quiet',
  search: 'find', theme: 'dark light color colour', shortcuts: 'keybinds hotkeys', status: 'dnd', settings: 'preferences', members: 'people',
}
const called = (c: Matchable, q: string) => ({ names: [c.name], also: q.length > 2 ? OTHER[c.name] : undefined })

const rank = (c: Matchable, q: string): number => {
  const name = c.name.toLowerCase()
  if (name.startsWith(q)) return 0
  if (name.includes(q)) return 1
  if (fit(q, called(c, q))) return 2
  const description = c.description.toLowerCase()
  const at = description.indexOf(q)
  if (at < 0) return -1
  for (let i = at; i >= 0; i = description.indexOf(q, i + 1)) if (i === 0 || !/[\p{L}\p{N}]/u.test(description[i - 1]!)) return 2
  return 3
}

export function matchCommands<T extends Matchable>(commands: T[], query: string, appOf?: (command: T) => string): T[] {
  const q = query.toLowerCase()
  if (!q) return commands.slice()
  const ranks: T[][] = [[], [], [], []]
  for (const c of commands) {
    const r = rank(c, q)
    if (r >= 0) ranks[r]!.push(c)
  }
  if (!ranks.some((r) => r.length)) ranks[0] = commands.map((c, at) => ({ c, at, n: nearly(q, called(c, q)) })).filter((x) => x.n).sort((a, b) => b.n - a.n || a.at - b.at).map((x) => x.c)
  if (!appOf) return ranks.flat()
  // Each app has one section and one tab. Order those sections by their best
  // match so a description in one app never wins over a name in another.
  const sections = new Map<string, T[]>()
  for (const matches of ranks) for (const c of matches) {
    const key = appOf(c)
    const section = sections.get(key)
    if (section) section.push(c)
    else sections.set(key, [c])
  }
  return [...sections.values()].flat()
}
