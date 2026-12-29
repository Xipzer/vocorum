import { nearly } from '../../src/finder.ts'
import { TYPED_EMOJI } from '../../src/letters.ts'
import { otherNames } from './emoji-words.ts'

/** What finds an emoji in the picker. */
export const emojiCalled = (name: string, short: string | undefined, emoji: string) => ({ names: [name, ...(short?.split(' ') ?? []), ...otherNames(emoji)] })

// What ":wo" offers in the message box: the emoji used before that match, newest first, as Discord ranks
// them, then the server's own, then the standard ones: named exactly that, by the short name people type
// from Discord (emoji.json), by Unicode's name or another word for it (emoji-words.ts), and last those that only hold
// it. Where there is none, the ones he may have meant.
export type Standard = readonly [emoji: string, name: string, short?: string]
const plain = (emoji: string) => emoji.replace(/\p{EMod}/gu, '').replaceAll('\uFE0F', '')
const slug = (name: string) => name.toLowerCase().replace(/[\s:]+/g, '_')
/** Every name an emoji goes by, the short ones first. */
export const emojiNames = ([, name, short]: Standard) => [...(short ? short.split(' ') : []), slug(name)]

export function suggestEmoji(q: string, server: ReadonlyArray<{ emoji: string; name: string }>, standard: readonly Standard[], used: readonly string[], toned: (emoji: string) => string) {
  const found = [
    ...server.filter((e) => e.name.toLowerCase().includes(q)).map((e) => ({ ...e, rank: 0 })),
    ...standard.flatMap((item) => {
      const names = emojiNames(item), own = names.length - 1
      let best: { name: string; rank: number } | undefined
      names.forEach((name, i) => {
        const at = name === q ? 1 : name.startsWith(q) ? 3 : name.includes(q) ? 5 : 0
        const rank = i === own ? at + 1 : at
        if (at && (!best || rank < best.rank)) best = { name, rank }
      })
      const other = otherNames(item[0]).some((name) => name === q) ? 2 : 7
      if (other < (best?.rank ?? 7)) best = { name: names[0]!, rank: other }
      return best ? [{ emoji: toned(item[0]), ...best }] : []
    }),
  ]
  const guess = !found.length
  if (guess) for (const item of standard) {
    const names = emojiNames(item), n = nearly(q, { names })
    if (n) found.push({ emoji: toned(item[0]), name: names[0]!, rank: 100 - n })
  }
  const recent = new Map(used.map((emoji, i) => [plain(emoji), i - used.length] as const).reverse())
  return found.map((e) => ({ ...e, rank: recent.get(plain(e.emoji)) ?? e.rank, ...(guess && { guess }) })).sort((a, b) => a.rank - b.rank).slice(0, 10)
}

/** The emoji whose whole name was just closed (":tada:"), outside code, with where it starts. */
export function closedEmoji(text: string, caret: number, server: readonly { name: string }[], standard: readonly Standard[]) {
  const before = text.slice(0, caret)
  const typed = TYPED_EMOJI.exec(before)?.[1]?.toLowerCase()
  // An open fence or an open backtick on this line: what is typed there is code.
  if (!typed || before.split('```').length % 2 === 0 || before.slice(before.lastIndexOf('\n') + 1).split('`').length % 2 === 0) return null
  if (server.some((e) => e.name.toLowerCase() === typed)) return null
  const named = (own: boolean) => standard.find((item) => { const names = emojiNames(item); return own ? names.at(-1) === typed : names.slice(0, -1).includes(typed) })
  const item = named(false) ?? named(true)
  return item ? { emoji: item[0], start: caret - typed.length - 2 } : null
}
