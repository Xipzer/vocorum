// A refused message can have been put back ahead of a typed command in an
// older draft. Keep those earlier words. Never recover the command or its
// arguments (which may span lines) as part of a message.
// A complete fenced example is ordinary draft text, including the lines
// after it. Only an actual command outside the block starts local input.
const fencesAndCommands = /^```[\s\S]*?```[^\S\r\n]*$|^[^\S\r\n]*(?:@silent\s+)?\/invite(?=\s|$)/gim
function inviteIndex(text: string) {
  if (!/\/invite(?=\s|$)/i.test(text)) return -1
  for (const hit of text.matchAll(fencesAndCommands)) {
    if (!hit[0].startsWith('```')) return hit.index
  }
  return -1
}
export const hasInvite = (text: string) => inviteIndex(text) >= 0
export const beforeInvite = (text: string) => {
  const at = inviteIndex(text)
  return at < 0 ? text : text.slice(0, at).replace(/\r?\n$/, '')
}

// Preserve the draft while typing the name one letter at a time or picking
// from '/'. A different command or ordinary edit leaves this path immediately.
export const invitePrefix = (text: string) => {
  const name = text.trimStart().replace(/^@silent\s+/i, '')
  return name.length > 0 && name.length < '/invite'.length && '/invite'.startsWith(name.toLowerCase())
}
export const reservedInvite = (name: string) => /^invite(?:\s|$)/i.test(name)

export type DraftRange = { value: string; start: number; end: number; direction: HTMLTextAreaElement['selectionDirection'] }

// Inspect just the replacement, including a name still being typed. The
// surrounding lines belong to the draft, not to the command or its arguments.
export function inviteReplacement(next: string, { value, start, end }: DraftRange) {
  const stop = next.length - (value.length - end)
  if (stop < start || !next.startsWith(value.slice(0, start)) || !next.endsWith(value.slice(end))) return null
  const part = next.slice(start, stop)
  if (!invitePrefix(part) && inviteIndex(part) !== 0) return null
  for (const hit of next.matchAll(fencesAndCommands)) {
    if (hit.index > start) break
    if (hit[0].startsWith('```') && start < hit.index + hit[0].length) return null
  }
  return part
}

// A paste into a bot's focused option lands after the "name: " chip. Only
// interpret this in a picked command, never in ordinary prose.
export const inviteOption = (text: string) => /:\s+((?:@silent\s+)?\/invite(?:\s[\s\S]*)?)$/i.exec(text)?.[1]
