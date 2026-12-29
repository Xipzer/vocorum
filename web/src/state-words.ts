// What a state of an agent is called, in one place: a heading, a filter, a card, a row and what a reader hears take it from here.
import type { SessionSummary } from './api.ts'
import { waitsToRetry } from './retrying.ts'
import { unheardWords, wasDoing } from './unheard.ts'

/** `unheard`: it worked when it was last heard of, and nobody can say whether it still does (unheard.ts). */
export type StateWord = SessionSummary['state'] | 'background' | 'unheard'
export const STATE_WORDS: Record<StateWord, string> = { waiting: 'Needs you', failed: 'Failed', busy: 'Working', background: 'In the background', unheard: 'Was working', done: 'Done', idle: 'Idle' }
/** What one agent is called: by its state, and what is known beside it (it tries again by itself, it worked in the background). */
export const stateName = (state: StateWord, session: SessionSummary | undefined) => (state === 'failed' && waitsToRetry(session) ? 'Waiting to retry' : state === 'unheard' && session ? wasDoing(session) : STATE_WORDS[state])
/** Among other words of a line: "library · Studio · needs you", and when one nobody hears of was heard last. */
export const stateWord = (state: StateWord, session: SessionSummary | undefined) => (state === 'unheard' && session ? unheardWords(session) : stateName(state, session)).replace(/^\w/, (c) => c.toLowerCase())
/** How many are so, for a reader: "1 needs you", "3 need you", "2 failed". */
export const stateCount = (state: StateWord, n: number) => `${n} ${state === 'waiting' && n !== 1 ? 'need you' : stateWord(state, undefined)}`
