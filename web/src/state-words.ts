// What a state of an agent is called, in one place: a heading, a filter, a card, a row and what a reader hears take it from here.
import type { SessionSummary } from './api.ts'
import { unheardWords } from './unheard.ts'

/** `unheard`: it worked when it was last heard of, and nobody can say whether it still does (unheard.ts). */
export type StateWord = SessionSummary['state'] | 'background' | 'unheard'
export const STATE_WORDS: Record<StateWord, string> = { waiting: 'Needs you', failed: 'Failed', busy: 'Working', background: 'In the background', unheard: 'Was working', done: 'Done', idle: 'Idle' }
/** Among other words of a line: "library · Studio · needs you". With `session`, whose it is, also when an agent nobody hears
 *  of was heard last. */
export const stateWord = (state: StateWord, session?: SessionSummary) => (state === 'unheard' && session ? unheardWords(session).replace('W', 'w') : STATE_WORDS[state].toLowerCase())
/** How many are so, for a reader: "1 needs you", "3 need you", "2 failed". */
export const stateCount = (state: StateWord, n: number) => `${n} ${state === 'waiting' && n !== 1 ? 'need you' : stateWord(state)}`
