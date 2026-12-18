// Which slash commands a typed "/query" offers, best first, as Discord's list orders them: names
// that start with it, then names that contain it, then descriptions with a word that starts with
// it, then descriptions that contain it anywhere. Within a rank the commands keep their order.

export type Matchable = { name: string; description: string }

const rank = (c: Matchable, q: string): number => {
  const name = c.name.toLowerCase()
  if (name.startsWith(q)) return 0
  if (name.includes(q)) return 1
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
