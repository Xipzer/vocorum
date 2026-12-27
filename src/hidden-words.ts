import { maskSecrets, REDACTED } from './mask-secrets.ts'
import { secretsOf } from './secret-patterns.ts'
import { spoilerSpans } from './spoiler-text.ts'

// Passwords and keys in what people read: a chat, a list's line, a search hit, an alert. What is hidden is decided by the
// one rule the logs and boards use (mask-secrets.ts); here is only where it stands and what is shown in its place.
//
//   coverSecrets ─▶ the chat (web/src/markdown.tsx): dots that hold their value's number, one press shows it
//   displayText  ─▶ every line that cannot be pressed: dots
//
// Only display copies: what a person copies, edits, sends or hands to an agent is the text as it was written.
export const DOTS = '••••••'
type Span = [start: number, end: number]

// Where the rule put its mark. The words between two marks stand in the text as they were, in their order, so a value lies
// between the earliest end of the words before it and the latest start of the words after it: never less than was hidden.
function marked(text: string): Span[] {
  const shown = maskSecrets(text)
  if (shown === text) return []
  const parts = shown.split(REDACTED), ends: number[] = [], spans: Span[] = []
  let at = 0
  for (const part of parts) ends.push((at = text.indexOf(part, at) + part.length))
  at = text.length
  for (let i = parts.length - 1; i > 0; i--) {
    at = text.lastIndexOf(parts[i]!, at - parts[i]!.length)
    if (text.slice(ends[i - 1]!, at) === REDACTED) continue
    // A colour of a terminal (\x1b[33m) is no part of the word it stands around.
    const [start, end] = withoutColours(text, [ends[i - 1]!, at])
    if (end > start && !(start > ends[i - 1]! && /^(?:true|false|null|undefined|\d{1,3}|[a-z]{1,2})$/.test(text.slice(start, end)))) spans.push([start, end])
  }
  return spans.reverse()
}

function withoutColours(text: string, [start, end]: Span): Span {
  const value = text.slice(start, end), begun = text.slice(0, start).endsWith('\x1b[')
  const before = (begun ? /^[\d;]*m(?:\x1b\[[\d;]*m)*/ : /^(?:\x1b\[[\d;]*m)+/).exec(value)?.[0].length ?? 0
  return [start + before, end - (/(?:\x1b\[[\d;]*m?)+$/.exec(value.slice(before))?.[0].length ?? 0)]
}

// NAME=value of the scanner's wider list (MONKEY=…): its value alone, the name is no secret.
const named = (text: string): Span[] => (/^[A-Z][A-Z0-9_]*\s*=/m.test(text) ? secretsOf(text).filter((s) => s.kind === 'env_secret' && !s.value.includes('[secret:'))
  .map((s): Span => [s.start + /^[^=]*=\s*/.exec(s.value)![0].length, s.end]) : [])

// The marks around a value belong to the text: **value**, `value`, "value".
function withoutMarks(text: string, [start, end]: Span): Span {
  for (const mark of ['```', '**', '__', '~~', '`', '*', '_', '"', "'"]) {
    const opens = text.startsWith(mark, start) && end - start > mark.length, closes = text.endsWith(mark, end) && text.slice(start, end).endsWith(mark) && end - start > mark.length
    if (opens && closes && end - start > 2 * mark.length) return withoutMarks(text, [start + mark.length, end - mark.length])
    if (opens && !closes && text.startsWith(mark, end)) return withoutMarks(text, [start + mark.length, end])
    if (closes && !opens && text.slice(0, start).endsWith(mark)) return withoutMarks(text, [start, end - mark.length])
  }
  return [start, end]
}

// The same words are drawn again and again, a chat that opens once more above all, and a long text takes a while to search.
// The last used stay, up to so many letters in all.
const LETTERS = 500_000
const searched = new Map<string, ReadonlyArray<Readonly<Span>>>()
let letters = 0

/** Where a text's secrets stand, in order, none over another. */
export function secretPlaces(text: string) {
  const known = searched.get(text)
  if (known) searched.delete(text)
  else letters += text.length
  const found = known ?? inOrder(text, [...marked(text), ...named(text)])
  searched.set(text, found)
  for (const [oldest] of searched) {
    if (letters <= LETTERS) break
    searched.delete(oldest)
    letters -= oldest.length
  }
  return found
}

// In a program names like key= and token: stand before code. There a secret has the form of a known key, or is written
// out between quotes: letters and numbers without a space.
const PROGRAM = /^(?:[jt]sx?|[cm]js|javascript|typescript|py|python|rs|rust|go|s?css|html?|xml|svg|java|[ch]|cpp|cs|swift|kt|php|rb|sql|lua|vue|svelte)$/i
const WRITTEN = /^(?=\S*\d)(?=\S*[A-Za-z])[^\s"'`{}()]{8,}$/, CODINGS = /^(?:base64(?:url)?|sha-?\d+|utf-?\d+\w*|aes-?\d+\S*)$/i
const inProgram = (text: string) => inOrder(text, [
  ...secretsOf(text).filter((s) => s.kind !== 'env_secret').map((s): Span => [s.start, s.end]),
  ...[...marked(text), ...named(text)].map((span) => withoutMarks(text, span)).filter(([start, end]) => /["'`]/.test(text[start - 1] ?? '') && WRITTEN.test(text.slice(start, end)) && !CODINGS.test(text.slice(start, end))),
])

function inOrder(text: string, spans: Span[]): Span[] {
  const out: Span[] = []
  for (const [start, end] of spans.sort((a, b) => a[0] - b[0] || b[1] - a[1])) {
    const last = out.at(-1)
    if (last && start < last[1]) last[1] = Math.max(last[1], end)
    else if (end > start) out.push([start, end])
  }
  return out.map((span) => withoutMarks(text, span))
}

/** Each secret of a text once, the longest first. */
export const secretsIn = (text: string) => [...new Set(secretPlaces(text).map(([start, end]) => text.slice(start, end)))].sort((a, b) => b.length - a.length)

const short = new Map<string, string>()
/** The text with dots for its secrets. */
export function displayText(text: string): string {
  if (text.length > 400) return dotted(text)
  // Lists ask for the same lines at every change.
  let shown = short.get(text)
  if (shown === undefined) {
    if (short.size >= 4000) short.clear()
    short.set(text, (shown = dotted(text)))
  }
  return shown
}
function dotted(text: string) {
  let out = '', from = 0
  for (const [start, end] of secretPlaces(text)) {
    out += text.slice(from, start) + DOTS
    from = end
  }
  return from ? out + text.slice(from) : text
}

// In a covered text a value is the dots and, in signs nobody sees, its number: where nothing can be pressed the dots remain.
const NUMBER = /•{6}((?:\uDB40[\uDD00-\uDDEF])+)/
export const COVERED = NUMBER.source
const numbered = (n: number): string => (n >= 240 ? numbered(Math.floor(n / 240) - 1) : '') + String.fromCharCode(0xdb40, 0xdd00 + (n % 240))
export function coveredNumber(signs: string): number {
  let n = -1
  for (let i = 1; i < signs.length; i += 2) n = (n + 1) * 240 + signs.charCodeAt(i) - 0xdd00
  return n
}

export type Covered = { text: string; values: string[] }
/** For the chat. A secret in a spoiler stays as it is: the spoiler is its cover, and one press opens that.
 *  `under`: the words above the text that are drawn apart from it, a card's title or a field's name. */
export function coverSecrets(text: string, under?: string): Covered {
  // It is its heading, and of one word also what stands before it on the line.
  for (const head of under ? [`${under}:\n`, ...(/^\s*\S+\s*$/.test(text) ? [`${under}: `] : [])] : []) {
    const whole = coverSecrets(head + text)
    if (whole.values.length && whole.text.startsWith(head)) return { ...whole, text: whole.text.slice(head.length) }
  }
  return covered(text, secretPlaces(text))
}
/** A file as it stands, by the ending of its name. */
export const coverFile = (kind: string, text: string) => covered(text, PROGRAM.test(kind) ? inProgram(text) : secretPlaces(text))

function covered(text: string, places: ReadonlyArray<Readonly<Span>>): Covered {
  if (!places.length) return { text, values: [] }
  const spoilers = text.includes('||') ? spoilerSpans(text) : [], values: string[] = []
  let out = '', from = 0
  for (const [start, end] of places) {
    if (spoilers.some(([a, b]) => a < end && start < b)) continue
    let at = start
    // A fence is a line of the text also where the value runs over it.
    for (const piece of text.slice(start, end).split(/(\n[ \t>]*```[^\n]*(?:\n|$))/)) {
      if (piece && !/^\n[ \t>]*```/.test(piece)) {
        out += text.slice(from, at) + DOTS + numbered(values.length)
        values.push(piece)
        from = at + piece.length
      }
      at += piece.length
    }
  }
  return { text: out + text.slice(from), values }
}
/** The text as it was written, for a copy or an address. */
export const uncovered = (text: string, values: readonly string[]) =>
  values.length ? text.replace(new RegExp(COVERED, 'g'), (dots, signs: string) => values[coveredNumber(signs)] ?? dots) : text
