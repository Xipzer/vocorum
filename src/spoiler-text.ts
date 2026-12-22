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
// start first. The chat (markdown.tsx) and every cut of a text (previews, limits) ask the same scanner: a text
// is never split inside a spoiler before the spoiler has been found.
//
// One pass from the left, linear in the text's length: nothing here backtracks, so a long run of
// bars or backticks costs no more than any other text.
export const SPOILER_WORD = 'Spoiler'

/** A spoiler's place in a text, its marks included. */
export type SpoilerSpan = readonly [start: number, end: number]

/** The next spoiler that starts in [from, until), read on from where the last call stopped, or null. */
export function spoilerScanner(text: string): (from: number, until?: number) => SpoilerSpan | null {
  // Backtick runs of a length that has no closing run further on: 1, 2, and 3 for a fence.
  const unclosed = [false, false, false, false]
  let i = text.includes('||') ? 0 : text.length
  return (from, until = text.length) => {
    i = Math.max(i, from)
    while (i < until) {
      const c = text[i]
      if (c === '\\') {
        i += i + 1 < text.length && /[^\w\s]/.test(text[i + 1]!) ? 2 : 1
      } else if (c === '`') {
        let run = 1
        while (text[i + run] === '`') run++
        const kind = Math.min(run, 3)
        const close = unclosed[kind] ? -1 : kind === 3 ? text.indexOf('```', i + 3) : closingRun(text, i + run, run)
        if (close < 0) unclosed[kind] = true
        i = close < 0 ? i + run : close + kind
      } else if (c === '|' && text[i + 1] === '|') {
        // At least one character inside, and the nearest closing mark.
        const close = text.indexOf('||', i + 3)
        const start = i
        // No closing mark from here on: none for any later opening either.
        i = close < 0 ? text.length : close + 2
        return close < 0 ? null : [start, i]
      } else i++
    }
    return null
  }
}

export function spoilerSpans(text: string): SpoilerSpan[] {
  const next = spoilerScanner(text)
  const out: SpoilerSpan[] = []
  for (let span = next(0); span; span = next(0)) out.push(span)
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

/** `text.split(mark)`, except inside a spoiler. `mark` is a global pattern. */
export function splitOutsideSpoilers(text: string, mark: RegExp): string[] {
  const spans = spoilerSpans(text)
  const out: string[] = []
  let from = 0
  for (const m of text.matchAll(mark)) {
    if (spans.some(([start, end]) => start <= m.index && m.index < end)) continue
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
