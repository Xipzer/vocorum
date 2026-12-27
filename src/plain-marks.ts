// Markdown taken off a line that cannot draw it (a title, a step, a preview), by the rules the chat draws it with
// (web/src/markdown.tsx): a name keeps the _, *, ~ and ` that are its own. Used by the hub and the app.

// An escaped sign is itself, _ too: Kimaki writes test\_laps\_v2.json.
// Code ends with its paragraph, as in the chat: a backtick left open takes no line of its own with it.
const LITERAL = /\\(_|[^\w\s])|```[\s\S]*?```|(`{1,2})((?:(?!\n[ \t]*(?:\n|(?:-#|#{1,3}|>{1,3}|[-*]|\d+\.) ))[\s\S])*?[^`])\2(?!`)|[\u{f0000}-\u{ffffd}]/gu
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

const HEAD = /^[ \t]{0,3}(?:(?:#{1,3}|-#|>{1,3})[ \t]+)+/gm
const NOTICE = /^<callout\b[^>\n]*>(?=\s*$|[\s\S]*<\/callout>\s*$)|<\/callout>[ \t]*$/gm
// Its head, the line under it that makes it a table, and its rows.
const TABLE = /^[ \t]*\|[^\n]*\|[ \t]*\n[ \t]*\|(?=[ \t:|]*-)[ \t:|-]*$(?:\n[ \t]*\|[^\n]*\|[ \t]*$)*/gm

/** `text` without what stands at the head of its lines (a heading, a quote, small text), its notices' marks and its tables' edges. */
export const dropLineMarks = (text: string) => text
  .replace(HEAD, '')
  .replace(NOTICE, '')
  .replace(TABLE, (table) => table.split('\n').filter((_, i) => i !== 1).map((row) => row.trim().slice(1, -1).trim()).join(' · '))

/** `text` without its bold, italic, underline, strike, spoiler and code marks, one in another too. */
export function dropMarks(text: string): string {
  for (let depth = 0; depth < 4; depth++) {
    const next = text.replace(MARKS, (_, _mark, words?: string, slanted?: string) => words ?? slanted!)
    if (next === text) break
    text = next
  }
  return text.replace(LEFT, '')
}
