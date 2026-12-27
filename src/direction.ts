// Arabic, Hebrew and their kin are read from right to left. The page stays from left to right and what stands in it takes its
// own direction, as Discord's: a name in a row from its first letter (`dir="auto"` on the element that holds it, which also cuts
// it: tests/truncation.test.ts), a message in each of its lines (web/src/markdown.tsx). Here is what the hub needs of it too, for
// the lines an alert has.

const TURNED = /[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufefc\u{10800}-\u{10fff}\u{1e800}-\u{1efff}]/u
const LETTER = /[\p{L}\u200e]/u
const APART = /[\u2066\u2067][^\u2069]*\u2069/g

/** Which way words run that have a letter from right to left, by their first; none for all others, whose page stays as it is. */
export function directionOf(text: string | null | undefined): 'rtl' | 'ltr' | undefined {
  if (!text || !TURNED.test(text)) return undefined
  // A place on a disk is read from its root.
  if (/^(~|[a-z]:)?[/\\]\S+$/i.test(text)) return 'ltr'
  // Mentions, emoji, times (`<@1>`, `<:boat:1>`) and code are not letters, nor is what an agent's question begins with.
  const words = text.replace(/<[^<>\s]*>|`[^`\n]*`|^\*{0,2}Question:\*{0,2}/g, '')
  // A name put into a line of the app (below) does not turn that line.
  return TURNED.test((LETTER.exec(words.replace(APART, '')) ?? LETTER.exec(words))?.[0] ?? '') ? 'rtl' : 'ltr'
}

const apart = (name: string) => { const way = directionOf(name); return way ? name.replace(/^([#@]?)([^]*)$/, `$1${way === 'rtl' ? '\u2067' : '\u2066'}$2\u2069`) : name }

/** A name in a sentence of the app where no element can be (a placeholder, a label): what stands beside it stays in its place,
 *  and so does the sign before it (`#`, `@`), which is the app's as the icon in a row is. The mark before it (U+200E) keeps a
 *  sentence that begins with it from left to right: `dir="auto"` looks into what is set apart. */
export const inSentence = <T extends string | null | undefined>(name: T) => (directionOf(name) ? `\u200e${apart(name!)}` : name) as T

/** Names beside each other in one line (`Harbour · Studio`): each by itself, so that they stay in this order. */
export const sideBySide = (names: Array<string | false | 0 | null | undefined>, by = ' · ') => {
  const line = names.filter((name): name is string => !!name).map(apart).join(by)
  return line.search(APART) >= 0 && LETTER.test(line.replace(APART, '')) ? `\u200e${line}` : line
}

/** Words of the app as they are copied: without the signs that set a name apart in them. */
export const asNamed = (text: string) => text.replace(/^\u200e|\u200e?([#@]?)[\u2066\u2067]|\u2069/g, '$1')
