// A failed run that the agent's machine will try again by itself (its Resume control waits) is not
// a plain failure: on a hub that says so (feature session-retrying), the thread reads "Waiting to
// retry" wherever it would read "failed", still in the failure's colour. Without it, as before.
import type { SessionSummary } from './api.ts'
import { store } from './store.ts'

const FEATURE = 'session-retrying'

/** The failed run waits to retry by itself. */
export const waitsToRetry = (s: SessionSummary | undefined) => s?.state === 'failed' && s.retrying === true && store.data.state?.features?.includes(FEATURE) === true

// The reason can be that alone, with its time or without (run-words.ts).
const AGAIN = /^(?:Waiting to try again\.?|Trying again)/
/** "Waiting to retry: <why>" for such a run, the bare reason for any other failure. */
export const failureLine = (s: SessionSummary | undefined, reason: string | undefined) => (waitsToRetry(s) ? (reason ? `Waiting to retry${AGAIN.test(reason) ? reason.replace(AGAIN, '') : `: ${reason}`}` : 'Waiting to retry') : reason)
