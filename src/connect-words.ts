// What the hub and its page both say of a friend with a Vocorum of their own.
import { inSentence } from './direction.ts'

/** How a job ends when all went well: its agent says that it was done. On the side of that agent it is DONE. */
export const doneBy = (name: string) => `${name}’s agent was done`
export const DONE = 'Done'
const wasDone = (why: string) => why === DONE || why.endsWith(doneBy(''))
/** Why it ended, where that was not because its agent was done. */
export const endedBy = (why: string | null | undefined) => (why && !wasDone(why) ? why : null)
/** What came of a job or question that got no answer: why, and what it was. */
export const cameToNothing = (why: string | null | undefined, what: string) => `${why || 'It is over'}: ${what}`

/** The user name a friend has here: nobody else can have one with a space and a capital, and it is nobody's to read. */
export const friendUsername = (peer: string) => `Friend ${peer.slice(0, 16)}`
export const isFriendUsername = (name: string) => /^Friend [0-9a-f]{16}$/.test(name)

/** What one file for a friend may have at most, and what is said of a larger one. */
export const MOST_FILE = 500_000_000
export const TOO_LARGE_FOR_FRIEND = `A file for a friend can have up to ${MOST_FILE / 1e6} MB.`

/** Why they can't be called: their computer can't be reached now, or their Vocorum knows no calls. */
export const cannotCall = (name: string, why: 'away' | 'old') =>
  why === 'away' ? `${inSentence(name)} can’t be reached right now.` : `${inSentence(name)}’s Vocorum can’t take calls yet.`

/** Version, key, secret and time, then the relay behind its length: with all that a link can be used. After it comes only the name. */
function whole(letters: string) {
  if (letters.length < 90 || letters.length > 800) return null
  const bytes = atob(letters.replace(/-/g, '+').replace(/_/g, '/').slice(0, letters.length - (letters.length % 4 === 1 ? 1 : 0))), at = (i: number) => bytes.charCodeAt(i)
  if (bytes.length < 71 || at(0) !== 1 || bytes.length < 70 + at(69)) return null
  return { madeAt: at(65) * 2 ** 24 + at(66) * 2 ** 16 + at(67) * 2 ** 8 + at(68) }
}
/** The link in what somebody copied, with whatever stands round it: words, quotation marks, a line under it. A mail folds a long
 *  line, and an answer to it puts ">" before each. Of several the newest. Null: none, or none that is whole. */
export function connectLinkIn(text: string): string | null {
  let best: { link: string; madeAt: number } | null = null
  for (const [, first, more] of text.slice(0, 100_000).matchAll(/vocorum:\/\/connect\/([\w-]+)((?:[ \t]*\r?\n[ \t>]*[\w-]+(?![^\s<>"”’')\]]))*)/gi)) {
    const lines = more!.split('\n').slice(1).map((l) => l.replace(/[\s>]/g, '')), full = 'vocorum://connect/'.length + first!.length
    let letters = first!, is = whole(letters)
    // Folded, every line but the last is as long as the first: the words of the next one are not taken for more of it.
    if (!is) for (const [i, line] of lines.entries()) {
      letters += line
      is = whole(letters)
      if (is && (line.length < full || !lines[i + 1])) break
    }
    if (is && (!best || is.madeAt > best.madeAt)) best = { link: `vocorum://connect/${letters}`, madeAt: is.madeAt }
  }
  return best?.link ?? null
}
