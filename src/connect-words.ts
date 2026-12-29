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
