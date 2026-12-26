// A spoiler's words where they cannot be drawn as a spoiler: a push body on a lock screen, the
// hub's plain lines, a one-line preview in the app. One rule for all of them, as Discord reads it:
//
//   ||words||            ─▶ "Spoiler" (over lines too; whatever it holds, code or a mention, goes)
//   x|| a ||y            ─▶ "x Spoiler y" (a space at the spoiler's own edge still parts the words)
//   \|\|words\|\|        ─▶ as written (an escaped mark opens nothing)
//   `||words||`, ```…``` ─▶ as written (code is literal), unless the spoiler opened before the code
//   ||never closed       ─▶ as written
//
//   ||a `||` b||         ─▶ "Spoiler` b||" (closed by the nearest mark, in code or after a backslash too)
//
// Discord web 698700: /^\|\|([\s\S]+?)\|\|/ at the reading position, so code and an escape win only where they
// start first. A heading, a small line (-#), a quote and a list item are each read on their own: what opens in one
// must close in it, or it is as written, and the next one's spoiler is its own. So is what bold, italic, underline
// and strike hold, and an address is an address. The chat (markdown.tsx) and every cut of a text (previews,
// limits) ask the same scanner: a text is never split inside a spoiler before the spoiler has been found.
//
// One pass from the left, linear in the text's length: nothing here backtracks, so a long run of
// bars or backticks costs no more than any other text.
export const SPOILER_WORD = 'Spoiler'

/** A spoiler's place in a text, its marks included. */
export type SpoilerSpan = readonly [start: number, end: number]

type Unit = { end: number }
const LINE = /^(> |>$|>>> )?(?:((?:#{1,3}|-#) )|([ \t]*)((?:[-*]|\d+\.) )?)/

/** For each line's start, what it is read as part of: where that ends, what opened in it must have closed. */
function unitsOf(text: string): Map<number, Unit> {
  const units = new Map<number, Unit>()
  const whole: Unit = { end: text.length }
  let quote: Unit | null = null
  const items: Array<Unit & { indent: number }> = []
  // An item holds the lines under it that are set in further, and ends before any other.
  const close = (indent: number, before: number) => {
    while (items.length && items.at(-1)!.indent > indent) items.pop()!.end = before
  }
  for (let start = 0; start <= text.length; ) {
    const newline = text.indexOf('\n', start)
    const end = newline < 0 ? text.length : newline
    const line = text.slice(start, end)
    const [, quoted, alone, lead = '', bullet] = LINE.exec(line)!
    if ((quoted === '> ' || quoted === '>') !== Boolean(quote) || quoted === '>>> ') {
      close(-1, start - 1)
      if (quote) quote.end = start - 1
      quote = quoted && quoted !== '>>> ' ? { end: text.length } : null
    }
    if (bullet) {
      close(lead.length - 2, start - 1)
      items.push({ indent: lead.length, end: text.length })
    } else close(lead.length - 1, start - 1)
    units.set(start, alone ? { end } : items.at(-1) ?? quote ?? whole)
    start = end + 1
  }
  return units
}

const ADDRESS = /https?:\/\/[^\s<]+[^\s<.,:;"')\]!?*_~|]/y

/** Where the bold, italic, underline or strike that opens at `at` closes (its closing mark), or -1. */
function emphasisEnds(text: string) {
  // Up to where a search for a closing mark found none: a later opening need not look there again.
  const none = new Map<string, number>()
  return (at: number, end: number) => {
    const c = text[at]!
    const mark = text[at + 1] === c ? c + c : c
    const single = mark.length === 1
    if (single && (c === '~' || /\s/.test(text[at + 1] ?? ' ') || (c === '_' && /\w/.test(text[at - 1] ?? ' ')))) return -1
    if ((none.get(mark) ?? 0) >= end) return -1
    for (let to = text.indexOf(mark, at + mark.length + 1); to >= 0 && to + mark.length <= end; to = text.indexOf(mark, to)) {
      if (!single) {
        while (c !== '~' && to + 2 < end && text[to + 2] === c) to++
        return to
      }
      if (text[to + 1] === c) to += 2
      else if (/[\s\\]/.test(text[to - 1]!) || (c === '_' && /\w/.test(text[to + 1] ?? ' '))) to++
      else return to
    }
    none.set(mark, end)
    return -1
  }
}

/**
 * The next spoiler that starts in [from, until), or null. It reads on from where the last call stopped, so code that
 * runs over `from` stays code; a spoiler it returned is left again by asking from before its end.
 */
export function spoilerScanner(text: string): (from: number, until?: number) => SpoilerSpan | null {
  // Backtick runs of a length that has no closing run further on: 1, 2, and 3 for a fence.
  const unclosed = [false, false, false, false]
  const marked = text.includes('||')
  const units = marked ? unitsOf(text) : new Map<number, Unit>()
  let i = marked ? 0 : text.length
  let returned = -1
  // Where what opens now must close: the innermost emphasis it stands in, or the line's unit.
  let unit: Unit = { end: text.length }
  const emphasisEnd = emphasisEnds(text)
  const within: number[] = []
  const closes = () => within.at(-1) ?? unit.end
  return (from, until = text.length) => {
    // Further on than the next line, or back into a spoiler that was not taken: read afresh from there.
    if (from > i + 1 || (from < i && i === returned)) {
      i = from
      within.length = 0
    }
    while (i < until) {
      const c = text[i]
      if (i === 0 || text[i - 1] === '\n') unit = units.get(i) ?? unit
      while (within.length && within.at(-1)! < i) within.pop()
      if (i === within.at(-1)) {
        within.pop()
        i += text[i + 1] === c ? 2 : 1
        continue
      }
      if (c === '\\') {
        i += i + 1 < text.length && /[^\w\s]/.test(text[i + 1]!) ? 2 : 1
      } else if (c === '`') {
        let run = 1
        while (text[i + run] === '`') run++
        const kind = Math.min(run, 3)
        const close = unclosed[kind] ? -1 : kind === 3 ? text.indexOf('```', i + 3) : closingRun(text, i + run, run)
        if (close < 0) unclosed[kind] = true
        i = close < 0 || close + kind > closes() ? i + run : close + kind
      } else if (c === '|' && text[i + 1] === '|') {
        // At least one character inside, and the nearest closing mark.
        const close = text.indexOf('||', i + 3)
        const start = i
        // No closing mark from here on: none for any later opening either.
        if (close < 0) i = text.length
        else if (close + 2 > closes()) i += 2
        else return [start, (i = returned = close + 2)]
      } else if (c === '*' || c === '_' || c === '~') {
        const close = emphasisEnd(i, closes())
        if (close >= 0) within.push(close)
        i += text[i + 1] === c ? 2 : 1
      } else if (c === 'h' && text.startsWith('http', i)) {
        ADDRESS.lastIndex = i
        i += ADDRESS.exec(text)?.[0].length ?? 1
      } else i++
    }
    return null
  }
}

export function spoilerSpans(text: string): SpoilerSpan[] {
  const next = spoilerScanner(text)
  const out: SpoilerSpan[] = []
  for (let span = next(0); span; span = next(span[1])) out.push(span)
  return out
}

/** The text with each spoiler replaced by `word` (or what it returns). Everything else is untouched. */
export function hideSpoilers(text: string, word: string | (() => string) = SPOILER_WORD): string {
  const put = typeof word === 'function' ? word : () => word
  let out = ''
  let from = 0
  for (const [start, end] of spoilerSpans(text)) {
    out += `${text.slice(from, start)}${/\s/.test(text[start + 2]!) ? ' ' : ''}${put()}${/\s/.test(text[end - 3]!) ? ' ' : ''}`
    from = end
  }
  return out + text.slice(from)
}

/** The first `at` characters, with `more` where it was cut; a spoiler cut short is closed again, so it still hides. */
export function cutText(text: string, at: number, more = ''): string {
  if (text.length <= at) return text
  const cut = spoilerSpans(text).find(([start, end]) => start < at && at < end)
  if (!cut) return text.slice(0, at) + more
  // Inside a mark: one of the spoiler's own characters stays, so the closing mark has something to hide.
  return `${text.slice(0, Math.min(Math.max(at, cut[0] + 3), cut[1] - 2))}${more}||`
}

/** `cutText` for words that are drawn: it ends with a whole word, not with the beginning of a list's next line, and what
 *  was opened before the end, bold or a code block, is closed there. */
export function cutWords(text: string, at: number): string {
  if (text.length <= at || spoilerSpans(text).some(([start, end]) => start < at && at < end)) return cutText(text, at, '…')
  // A long run without a space, an address or a key, is cut where it is.
  const words = /\s/.test(text[at]!) ? text.slice(0, at) : text.slice(0, at).replace(/(\s)\S{1,15}$/, '$1')
  const said = words.replace(/\s+$/, '').replace(/\n[ \t]*(?:[-*]|\d+\.|#{1,3}|>)$/, '').replace(/\s+$/, '')
  if ((said.match(/^```/gm)?.length ?? 0) % 2) return `${said}…\n\`\`\``
  const line = said.slice(said.lastIndexOf('\n') + 1).replace(/`[^`]*`/g, '')
  return (line.match(/\*\*/g)?.length ?? 0) % 2 ? `${said}…**` : `${said}…`
}

/** `text.split(mark)`, except inside a spoiler. `mark` is a global pattern. */
export function splitOutsideSpoilers(text: string, mark: RegExp): string[] {
  const spans = spoilerSpans(text)
  const out: string[] = []
  let from = 0
  let next = 0
  for (const m of text.matchAll(mark)) {
    while (next < spans.length && spans[next]![1] <= m.index) next++
    if (next < spans.length && spans[next]![0] <= m.index) continue
    out.push(text.slice(from, m.index))
    from = m.index + m[0].length
  }
  return [...out, text.slice(from)]
}

// Inline code closes at the next run of exactly as many backticks as opened it.
function closingRun(text: string, start: number, length: number): number {
  for (let at = text.indexOf('`', start); at >= 0; ) {
    let run = 1
    while (text[at + run] === '`') run++
    if (run === length) return at
    at = text.indexOf('`', at + run)
  }
  return -1
}

/** A message's components for a line's words: a box its bot sent as a spoiler (a container, `spoiler: true`) says only the word.
 *  Pictures and files (a gallery, a file) are left out: as words they are their signed address, with the name in it.
 *  Each text's own spoilers say only the word too: read as one, a lone mark in the text before would pair with theirs and show them. */
export function coverBoxes<T>(components: T): T {
  if (!Array.isArray(components)) return components
  return components.filter((c) => c?.type !== 12 && c?.type !== 13).map((c) => {
    if (!c || typeof c !== 'object') return c
    if (c.type === 10 && typeof c.content === 'string') return { ...c, content: hideSpoilers(c.content, `||${SPOILER_WORD}||`) }
    if (c.type === 17 && c.spoiler) return { ...c, components: [{ type: 10, content: SPOILER_WORD }] }
    return Array.isArray(c.components) ? { ...c, components: coverBoxes(c.components) } : c
  }) as T
}
