// Which posts of a machine's Discord bot the hub has already, as drawn by its own bot. The two write the same session
// under other ids, so they are told by their words: near in time, the same text, one to one. Pure (import.ts).
import { componentText } from '../message-words.ts'
import { snowflakeTime } from './rest.ts'

type Shown = { type?: number; content?: string; components?: unknown; embeds?: unknown[]; attachments?: Array<{ filename?: string }> }
export type Post = Shown & { id: string }
/** `typed`: by a person in the hub; the bot on Discord repeats that with their name before it. */
export type Drawn = Shown & { at: number; typed: boolean }

export const REPLY_WINDOW = 3 * 60_000
// The hub was away: its bot's posts wait on that machine and arrive all at once.
export const LATE = 24 * 3_600_000
// Discord takes 2000 characters, the hub any length: only a longer one is cut there in the middle of a line.
const CUT_FROM = 1900
// This much of the same text is no accident.
const SURE = 100
// Message types somebody wrote. The others (a rename, a pin) are Discord's own lines.
const WRITTEN = new Set([0, 19, 20, 23])

// Ids and names of people, emoji and commands differ between the two sides, and a repeated prompt loses its headings.
const plain = (line: string) =>
  line
    .replace(/<a?:(\w+):\d+>/g, ':$1:')
    .replace(/<\/([^:>]+):\d+>/g, '/$1')
    .replace(/<#\d+>/g, '#')
    .replace(/\u200b/g, '')
    .replace(/<@[!&]?\d+>|@[\p{L}\p{N}_.-]*[\p{L}\p{N}_]/gu, '@')
    .replace(/^\s*#{1,6}\s+/, '')
    .replaceAll('**', '')
    .replace(/\s+/g, ' ')
    .trim()

const FENCE = /^\s*(?:`{3,}|~{3,})[^`]*$/
const REPEATED = /^\s*(?:-# )?» (?:\*\*(.*?):\*\*)?/
// What the bot says under a repeated prompt.
const UNDER = /^(?:Queued\b|No longer queued|Removed from queue|Merged into|News, |from )/

// What each side shows its own way: a pressed button, a page put beside the thread.
const OWN_WAY = /^(?:User clicked: |Workspace · )[^\n]*$/

// What a status line is about, without its numbers: "thinking · 6s" ends as "thought · 34s".
function kindOf(line: string) {
  if (/^[┣◼]/.test(line)) return 'tool'
  if (/^\*(?!using ).*\*$/.test(line)) return 'footer'
  const word = /^\*?([^\s\d:,.]*)/.exec(line)![1]!.toLowerCase()
  return word === 'thought' ? 'thinking' : word
}

function read(m: Shown) {
  const words: string[] = [], status: string[] = []
  let repeats = false, under = false, fromHub = false
  const embeds = (m.embeds ?? []) as Array<{ title?: string; description?: string }>
  const text = [m.content, componentText(m.components), ...embeds.flatMap((e) => [e?.title, e?.description])].join('\n')
  for (const raw of text.split('\n')) {
    // Where Discord cuts code in two it closes the fence and opens another.
    if (FENCE.test(raw)) continue
    const prompt = REPEATED.exec(raw)
    if (prompt) {
      repeats = under = true
      fromHub ||= Boolean(prompt[1]?.endsWith('(Vocorum)'))
    }
    const small = /^\s*-# /.test(raw)
    const line = plain(prompt ? raw.slice(prompt[0].length) : raw.replace(/^\s*-# /, ''))
    if (!line) continue
    if (!small) under = Boolean(prompt)
    if (small && !prompt && (!under || UNDER.test(line))) status.push(line)
    else words.push(line)
  }
  // Files alone are known by their names.
  if (!words.length) words.push(...(m.attachments ?? []).map((a) => `file ${(a.filename ?? '').replace(/[^\p{L}\p{N}]+/gu, '_')}`))
  return { words: words.join('\n'), status: status.join('\n'), kinds: new Set(status.length || words.length ? status.map(kindOf) : ['nothing']), repeats, fromHub, long: text.length > CUT_FROM }
}

/** The ids of those posts the hub holds already, or held: `gone` is when somebody deleted something written here. */
export function alreadyDrawn(posts: Post[], here: Drawn[], gone: number[] = []): Set<string> {
  const held = new Set<string>()
  // `left`: the lines no post was found in yet.
  const drawn = here.map((m) => {
    const said = read(m)
    return { ...said, at: m.at, typed: m.typed, left: `\n${said.words}\n`, used: false, begun: false }
  })
  type There = (typeof drawn)[number]
  const open = posts.map((m) => ({ ...read(m), id: m.id, at: snowflakeTime(m.id), written: WRITTEN.has(m.type ?? 0) })).sort((a, b) => a.at - b.at)
  type Asked = (typeof open)[number]
  const away = (p: Asked, d: There) => Math.abs(d.at - p.at)
  const near = (p: Asked, d: There) => away(p, d) <= REPLY_WINDOW
  const late = (p: Asked, d: There) => (d.at > p.at || d.typed) && away(p, d) <= LATE
  const alike = (p: Asked, d: There) => (d.typed ? p.repeats : p.repeats === d.repeats)

  // The same text, the nearest first.
  const byWords = new Map<string, There[]>()
  for (const d of drawn) if (d.words) byWords.set(d.words, [...(byWords.get(d.words) ?? []), d])
  const pairs = open.flatMap((p) => (p.written ? (byWords.get(p.words) ?? []) : []).filter((d) => alike(p, d) && (near(p, d) || late(p, d))).map((d) => ({ p, d, away: away(p, d) })))
  for (const { p, d } of pairs.sort((a, b) => a.away - b.away)) {
    if (held.has(p.id) || d.used) continue
    held.add(p.id)
    d.used = true
  }

  // A part of a longer one, or lines the hub has in several: each stretch of text answers for one post.
  const take = (d: There, text: string) => {
    let from = d.left.indexOf(`\n${text}\n`), size = text.length + 2
    if (from < 0 && d.long) {
      const flat = d.left.replaceAll('\n', ' '), part = ` ${text.replaceAll('\n', ' ')}`
      from = flat.indexOf(`${part} `)
      // A word longer than a message is cut anywhere.
      if (from < 0 && text.length >= SURE) {
        from = flat.indexOf(part)
        size = text.length + 1
      }
    }
    if (from < 0) return false
    d.left = `${d.left.slice(0, from)}\n${d.left.slice(from + size)}`
    return (d.begun = true)
  }
  for (const p of open) {
    if (held.has(p.id) || !p.written || !p.words) continue
    const there = drawn.filter((d) => !d.used && d.words && alike(p, d) && (near(p, d) || (d.long && late(p, d) && (d.begun || p.words.length >= SURE)))).sort((a, b) => away(p, a) - away(p, b))
    const before = there.map((d) => ({ d, left: d.left, begun: d.begun }))
    if (there.some((d) => take(d, p.words)) || (there.length > 1 && p.words.split('\n').every((line) => there.some((d) => take(d, line))))) held.add(p.id)
    else for (const { d, left, begun } of before) Object.assign(d, { left, begun })
  }

  for (const p of open) {
    if (held.has(p.id)) continue
    if (!p.written) {
      if (drawn.some((d) => !d.typed && near(p, d))) held.add(p.id)
    } else if (!p.words) {
      // How far it is, not what it says: each side words that its own way. Only an error is worth its own look.
      const has = (kind: string) => drawn.some((d) => !d.typed && near(p, d) && d.kinds.has(kind))
      const beside = p.kinds.has('✗') ? [...p.kinds].every(has) : drawn.some((d) => !d.typed && near(p, d))
      if (beside || (p.status && drawn.some((d) => !d.typed && d.status === p.status && late(p, d)))) held.add(p.id)
    } else if (OWN_WAY.test(p.words)) {
      if (drawn.some((d) => !d.typed && near(p, d))) held.add(p.id)
    } else if (p.fromHub) {
      // Typed in the hub, and changed since or said aloud: its words are not the same there.
      const source = drawn.filter((d) => d.typed && !d.used && !d.begun && near(p, d)).sort((a, b) => away(p, a) - away(p, b))[0]
      if (!source) continue
      source.used = true
      held.add(p.id)
    }
  }
  // Its words are not kept: a post nearer to it than to anything here that has no post of its own was its copy.
  const alone = drawn.filter((d) => !d.used && !d.begun && !(d.status && !d.words && open.some((p) => held.has(p.id) && !p.words && near(p, d)))).map((d) => d.at)
  for (const p of open) {
    const nearest = (all: number[]) => Math.min(...all.map((at) => Math.abs(at - p.at)), Infinity)
    const since = nearest(gone)
    if (!held.has(p.id) && since <= REPLY_WINDOW && since <= nearest(alone)) held.add(p.id)
  }
  return held
}
