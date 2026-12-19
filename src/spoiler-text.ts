// A spoiler's words where they cannot be drawn as a spoiler: a push body on a lock screen, the
// hub's plain lines, a one-line preview in the app. One rule for all of them, as Discord reads it:
//
//   ||words||            ─▶ "Spoiler" (over lines too; whatever it holds, code or a mention, goes)
//   x|| a ||y            ─▶ "x Spoiler y" (a space at the spoiler's own edge still parts the words)
//   \|\|words\|\|        ─▶ as written (an escaped mark opens nothing)
//   `||words||`, ```…``` ─▶ as written (code is literal), unless the spoiler opened before the code
//   ||never closed       ─▶ as written
//
// One pass from the left, linear in the text's length: nothing here backtracks, so a long run of
// bars or backticks costs no more than any other text.
export const SPOILER_WORD = 'Spoiler'

/** The text with each spoiler replaced by `word` (or what it returns). Everything else is untouched. */
export function hideSpoilers(text: string, word: string | (() => string) = SPOILER_WORD): string {
  if (!text.includes('||')) return text
  const put = typeof word === 'function' ? word : () => word
  // Backtick runs of a length that has no closing run further on: 1, 2, and 3 for a fence.
  const unclosed = [false, false, false, false]
  let out = ''
  let from = 0
  let i = 0
  while (i < text.length) {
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
      // No closing mark from here on: none for any later opening either.
      if (close < 0) break
      out += `${text.slice(from, i)}${/\s/.test(text[i + 2]!) ? ' ' : ''}${put()}${/\s/.test(text[close - 1]!) ? ' ' : ''}`
      i = from = close + 2
    } else i++
  }
  return out + text.slice(from)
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
