// What Kimaki writes when an agent asks to be allowed something: a head, who asks, the kind, the exact words of it in
// backticks, and once it is over one last line that says how. Two wordings: "⚠️ **Permission Required**" until October
// 2026, "**Permission required**" since. Whatever here is not known for certain gives null, and the message is drawn as
// it was written: nothing he is asked for may be left out of the card.

export type PermissionAsk = {
  type: string
  patterns: string[]
  from: string | null
  outside: boolean
  /** The message was too short for all of it: the last pattern stops in the middle. */
  cut: boolean
  /** Too long for the card, it stands in the messages above it: how much of it does not, and whether one of them was lost. */
  above: { missing: number; of: number; lost: boolean } | null
  outcome: 'accepted' | 'always' | 'rejected' | 'expired' | 'dismissed' | 'over' | null
}

const ABOVE = /^the text above(?:, whole$|\. \*\*Its last (\d+) of (\d+) characters are not shown\.\*\* If in doubt, deny it and ask the agent for a shorter one\.$)/
const LOST = /(\n\*\*Pattern:\*\* the text above[^\n`]*)\n\*\*Part of the text above could not be sent\.\*\* If in doubt, deny it\.$/
const HEAD = /^\s*(⚠️?\s*)?\*\*Permission Required\*\*[ \t]*(?=\n|$)/i
// Only the last line says it: what is asked for can hold any of these words itself.
const ENDS: Array<[RegExp, NonNullable<PermissionAsk['outcome']>]> = [
  [/^✅ Permission \*\*accepted\*\* \(auto-approve.*$|^✓ _Accepted always_$/i, 'always'],
  [/^✅ Permission \*\*accepted\*\*$|^✓ _Accepted_$/i, 'accepted'],
  [/^❌ Permission \*\*rejected\*\*$|^✗ _Denied_$/i, 'rejected'],
  [/^_Permission expired\b.*_$/i, 'expired'],
  [/^_Permission dismissed\b.*_$/i, 'dismissed'],
  [/^(?:-# |_)No longer pending_?$/i, 'over'],
]

/** What the agent asks for, in plain words, by OpenCode's permission type (OpenCode 2 says `shell` for `bash` and `subagent` for `task`). */
const TITLES: Record<string, string> = {
  bash: 'Run this command?', shell: 'Run this command?', edit: 'Change these files?', write: 'Write these files?', read: 'Read these files?',
  external_directory: 'Work outside the project?', webfetch: 'Fetch from the web?', websearch: 'Search the web?',
  task: 'Start a helper agent?', subagent: 'Start a helper agent?', doom_loop: 'Keep going? It is repeating itself.',
}
export const permissionTitle = (type: string) => (Object.hasOwn(TITLES, type) ? TITLES[type]! : `Allow ${type.replace(/_/g, ' ')}?`)
export const OUTSIDE = 'This is outside the project folder.'
export const CUT = 'Cut short: this is not all of it.'
export const ALWAYS = 'Always allow'
const OVER: Record<NonNullable<PermissionAsk['outcome']>, string> = { accepted: 'Accepted', always: 'Accepted', rejected: 'Denied', expired: 'Expired', dismissed: 'Dismissed', over: 'No longer pending' }

/** One line of it, for the lists and alerts, in the words of its card; null where the message is not one, or the line could not say what is asked. */
export function permissionWords(content: string): string | null {
  const ask = parsePermission(content)
  if (!ask || ask.above) return null
  return [permissionTitle(ask.type), ask.from && `for ${ask.from}`, ask.patterns.map((p) => `\`${p}\``).join(', '), ask.outside && OUTSIDE, ask.cut && CUT, ask.outcome && `· ${OVER[ask.outcome]}`].filter(Boolean).join(' ')
}

export function parsePermission(content: string): PermissionAsk | null {
  const head = HEAD.exec(content)
  if (!head) return null
  let rest = content.slice(head[0].length).trimEnd()
  const last = rest.slice(rest.lastIndexOf('\n') + 1).trim()
  const outcome = ENDS.find(([says]) => says.test(last))?.[1] ?? null
  if (outcome) rest = rest.slice(0, rest.lastIndexOf('\n') + 1).trimEnd()
  const lost = LOST.test(rest)
  if (lost) rest = rest.replace(LOST, '$1')
  const at = /^\*\*Pattern:\*\*[ \t]*/m.exec(rest)
  const before = at ? rest.slice(0, at.index) : rest, asked = at ? rest.slice(at.index + at[0].length) : ''
  const field = (name: string) => new RegExp(`^\\*\\*${name}:\\*\\*[ \\t]*\`([^\`]*)\`[ \\t]*$`, 'm').exec(before)?.[1] ?? null
  const type = field('Type')
  if (!type) return null
  const outside = /^.*outside the project.*$/im
  const patterns: string[] = []
  let cut = false
  const far = ABOVE.exec(asked)
  const left = far ? '' : asked.replace(/`([^`]*)(`|$)/g, (_, words: string, end: string) => {
    cut ||= !end
    patterns.push(words)
    return ''
  })
  // A line or a word beside the ones above.
  const unknown = before.replace(outside, '').replace(/^\*\*(?:From|Type):\*\*[ \t]*`[^`]*`[ \t]*$/gm, '')
  if (/[^\s,]/.test(left) || /\S/.test(unknown)) return null
  // The old wording put several into one pair of backticks.
  return { type, patterns: (head[1] ? patterns.flatMap((p) => p.split(', ')) : patterns).filter(Boolean), from: field('From'), outside: outside.test(before), cut, above: far && { missing: Number(far[1] ?? 0), of: Number(far[2] ?? 0), lost }, outcome }
}

type Part = { type: number; [field: string]: unknown }

const BUTTON = /^permission_(once|always|reject):|^perm:[^:]+:(once|always|reject)$/
/** What a button of it does, by its id. */
export const permissionButton = (id: string) => { const kind = BUTTON.exec(id); return kind && (kind[1] ?? kind[2]!) }

/** Its three buttons, by what they do. */
export function permissionButtons(components: Part[] | undefined): { once?: string; always?: string; reject?: string } {
  const found: Record<string, string> = {}
  for (const row of components ?? []) for (const c of (row.type === 1 ? row['components'] ?? [] : []) as Part[]) {
    if (c.type !== 2 || typeof c['custom_id'] !== 'string' || c['disabled']) continue
    const kind = permissionButton(c['custom_id'])
    if (kind) found[kind] ??= c['custom_id']
  }
  return found
}
