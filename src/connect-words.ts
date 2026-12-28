// What the hub and its page both say of a friend with a Vocorum of their own.
import { inSentence } from './direction.ts'

/** Why they can't be called: their computer can't be reached now, or their Vocorum knows no calls. */
export const cannotCall = (name: string, why: 'away' | 'old') =>
  why === 'away' ? `${inSentence(name)} can’t be reached right now.` : `${inSentence(name)}’s Vocorum can’t take calls yet.`
