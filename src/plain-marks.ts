// Markdown taken off a line that cannot draw it (a title, a step, a preview), by the rules the chat draws it with
// (web/src/markdown.tsx): a name keeps the _, *, ~ and ` that are its own. Used by the hub and the app.

// An escaped sign is itself, _ too: Kimaki writes test\_laps\_v2.json.
const LITERAL = /\\(_|[^\w\s])|```[\s\S]*?```|(`{1,2})([\s\S]*?[^`])\2(?!`)|[\u{f0000}-\u{ffffd}]/gu
const SLOT = /[\u{f0000}-\u{ffffd}]/gu

/** What the marks are not read in (an escaped sign, code, and what the caller saves) held apart, one private-use character
 *  each, so it fits where it was; `restore` puts it back. */
export function holdLiterals(text: string) {
  const literals: string[] = []
  const save = (value: string) => String.fromCodePoint(0xf0000 + literals.push(value) - 1)
  const body = text.replace(LITERAL, (part, escaped?: string, ticks?: string, code?: string) => {
    if (escaped) return save(escaped)
    if (ticks && code) return save(code)
    return part.startsWith('```') ? ' ' : save(part)
  })
  return { body, save, restore: (s: string) => s.replace(SLOT, (slot) => literals[slot.codePointAt(0)! - 0xf0000] ?? slot) }
}

// _ is a mark only at a word's edge: test_laps_v2.json is a name. So is *.png and page-*.
const MARKS = /(\*\*|__|\*(?!(?!(?:[-./][^\s*]*[^\s*/]|\.{3}[^*\n]*[^\s*])\*(?![\w*./]))[-.,;:/)\]]|\*(?!\*))|~~|\|\||`)(?=\S)([\s\S]*?\S)\1|(?<!\w)_(?=[^\s_])([\s\S]*?[^\s_])_(?!\w)/g
// One whose end was cut away with the rest of the line. In src/**/*.ts it is no mark.
const LEFT = /(?<![^\s([{"'])(?:\*\*(?![\s/*.]|$)|``?(?=\S))/g

/** `text` without its bold, italic, underline, strike, spoiler and code marks, one in another too. */
export function dropMarks(text: string): string {
  for (let depth = 0; depth < 4; depth++) {
    const next = text.replace(MARKS, (_, _mark, words?: string, slanted?: string) => words ?? slanted!)
    if (next === text) break
    text = next
  }
  return text.replace(LEFT, '')
}
