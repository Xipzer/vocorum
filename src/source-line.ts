// The line under a prompt that came from another thread or computer (Kimaki src/session-links.ts, sourceLine). By itself, and
// without the hub, as writer-in.ts: the app takes the words of a list's line from preview-text.ts, which needs this.

export const FROM = /^-# from (.+?)(?: · thread (\d{17,20}))?(?: · session (ses_\w+))?$/gm

/** The thread that one of several taken together says it is from: also with the names of its files behind the line. */
export const threadOf = (part: string) => [...part.matchAll(/^-# from .+? · thread (\d{17,20})\b/gm)].at(-1)?.[1]

/** Prompts written out for another agent, whom Kimaki calls CLI, and queued ones taken together. A person's has his name there,
 *  and the line under it is his own words. */
export const WRITTEN = /^-# » (?:\*\*CLI:\*\*|Queued message|Merged \d+ queued messages)/

/** What Kimaki says under such a prompt, on its last lines. */
export const NOTE = /^-# (?:Queued at position \d.*|Merged into one queued message|No longer queued|Still queued, see below|Removed from queue|Read <t:\d+:t>|Edited|One message deleted|News, starts no run)$/

/** Its words without these. */
export function unnoted(words: string) {
  const lines = words.split('\n')
  return lines.slice(0, lines.findLastIndex((line, i) => i === 0 || !NOTE.test(line)) + 1).join('\n')
}

// Queued ones taken together, each with whose it is and the minute it came: `-# **CLI** 14:45: The page is up.`
const TOGETHER = /^-# » (?:Merged (\d+) queued messages|Queued message)$/, EACH = /^-# \*\*([^*\n]+)\*\* (\d\d?:\d\d): /m
export type MergedPart = { who: string; clock: string; words: string }
/** Each of them. Null for every other message, and where words that look like the beginning of one leave open whose is which. */
export function mergedParts(content: string): MergedPart[] | null {
  const head = TOGETHER.exec(content.split('\n', 1)[0]!)
  if (!head) return null
  const [, ...cut] = content.split(EACH), parts: MergedPart[] = []
  for (let i = 0; i < cut.length; i += 3) parts.push({ who: cut[i]!, clock: cut[i + 1]!, words: cut[i + 2]!.trimEnd() })
  return parts.length === Number(head[1] ?? 1) ? parts : null
}

// Also with the names of its files behind it, or cut short.
const TOLD = /^(?:-# )+from .+? · (?:thread|session)\b.*$/gm

/** Such a prompt without the line that says where it comes from. */
export const withoutLines = (content: string) => (WRITTEN.test(content) ? content.replace(TOLD, '').trimEnd() : content)
