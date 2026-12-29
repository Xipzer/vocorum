import { fileWords } from './file-words.ts'
import { linesOfToday } from './old-lines.ts'
import { runWords } from './run-words.ts'
import { withoutLines } from './source-line.ts'
import { spoilerSpans } from './spoiler-text.ts'
import { writerIn } from './writer-in.ts'

// A one-line preview's words (a DM's line in the Messages list): at most PREVIEW_MAX code points
// (and a closing mark), cut between tokens. The hub cuts what it sends and the app what it hears live, by this one rule.
export const PREVIEW_MAX = 200

// What a cut must not halve: a mention, role, channel, custom emoji, timestamp or command tag, and a
// link. A spoiler or a code span cut short is closed again, so its words stay hidden or literal.
const TOKEN = /<(?:@[!&]?\d+|#\d+|a?:\w+:\d+|t:-?\d+(?::\w)?|\/[^<>\n]+:\d+)>|https?:\/\/[^\s<]+/g
const CODE = /`[^`]*`/g

const spans = (re: RegExp, text: string) => [...text.matchAll(re)].map(m => [m.index, m.index + m[0].length] as const)
const across = (at: number) => ([start, end]: readonly [number, number]) => start < at && at < end

export function previewText(words: string) {
  // Before the cut, which would leave half of the line that says where it comes from.
  const content = withoutLines(words)
  const points = [...content]
  if (points.length <= PREVIEW_MAX) return content
  let at = points.slice(0, PREVIEW_MAX).join('').length
  const code = spans(CODE, content)
  const outsideCode = ([start]: readonly [number, number]) => !code.some(([s, e]) => s <= start && start < e)
  const token = spans(TOKEN, content).filter(outsideCode).find(across(at))
  if (token) at = token[0]
  // The spoiler first: code inside it, cut short and closed, would leave the spoiler open and its words showing.
  const inSpoiler = spoilerSpans(content).find(across(at))
  if (inSpoiler) return content.slice(0, Math.max(at, inSpoiler[0] + 3)) + '||'
  const inCode = code.find(across(at))
  if (inCode) return content.slice(0, at) + '`'
  return content.slice(0, at)
}

// A list line's message (DmPreview): who sent it (`writer` as in the message, to be told by asRead alone), its words cut to a line's worth, how many files.
// The DM list and a thread's card under its starter (client-api.ts state, events.ts) both use it.
export function messagePreview(row: { id: string; authorId: string; content: string; attachments: string; components: string; flags?: number; extra: string | null }) {
  const writer = writerIn(row.extra)
  let attachments: Attachments = [], components: unknown[] = []
  try { attachments = JSON.parse(row.attachments) as typeof attachments; components = JSON.parse(row.components) as unknown[] } catch {}
  return { id: row.id, author_id: row.authorId, ...previewWords({ content: row.content, attachments, components, flags: row.flags }), ...(writer && { writer }) }
}

type Attachments = NonNullable<Parameters<typeof fileWords>[0]['attachments']>
/** The part of it that an edit changes. */
export function previewWords(m: { content?: string | null; attachments?: Attachments; components?: unknown[]; flags?: number }) {
  const content = previewText(runWords(m.components, linesOfToday(m.content ?? ''))), carries = content.trim() ? '' : fileWords(m)
  return { content, attachments: m.attachments?.length ?? 0, ...(carries && { carries }) }
}
