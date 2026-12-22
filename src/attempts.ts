// What a person presses or makes in the app happens once, however often its request comes. The app
// sends its own id for the attempt, and the same id when it asks again after an answer it never got
// (a lost connection, a restart of the hub): that one is given what the first did, and does nothing
// more. Attempts are kept per person, so no one is ever given another's, and with what was asked, so
// something else under the same id is refused. The caller checks rights before it comes here, on every
// request. Kept for COMMAND_ATTEMPT_MS.

import { HttpError } from './auth.ts'
import { sha256, type HubStore } from './store.ts'

// The app's id for one attempt (web/src/outbox.ts, api.ts): null from an app that sends none.
export const attemptOf = (value: unknown): string | null => {
  if (value === undefined || value === null) return null
  if (typeof value !== 'string' || !value || value.length > 100) throw new HttpError(400, 'attempt must be a string of at most 100 characters')
  return value
}

// In /client/state features: buttons, menus, forms, new posts and new channels take an attempt.
export const ATTEMPTS_FEATURE = 'attempts'

export class Attempts {
  // Being done now, by person and attempt: the same attempt again joins it.
  private readonly running = new Map<string, { fingerprint: string; answer: Promise<unknown> }>()

  constructor(private readonly store: () => HubStore) {}

  /**
   * An interaction given to a bot. `start` hands it over: `delivered` is how many bots were connected to take
   * it. `answer` is the bot's answer to the interaction with that id, asked for by the first request and by
   * those after it (`before`).
   */
  interaction<T>(userId: string, attempt: string, fingerprint: string, what: 'command' | 'action', start: () => Promise<{ id: string; delivered: number }>, answer: (id: string, before: boolean) => Promise<T>): Promise<T> {
    return this.join(userId, attempt, fingerprint, what, async () => {
      const store = this.store()
      const earlier = await store.claimCommandAttempt(userId, attempt, fingerprint)
      if (earlier) {
        if (earlier.fingerprint !== fingerprint) throw changed(what)
        // Taken, and the hub stopped before it knew which interaction it started.
        if (earlier.interactionId === null) throw new HttpError(409, `This ${what} may have run. Check the thread before running it again.`)
        return answer(earlier.interactionId, true)
      }
      let started: { id: string; delivered: number }
      try {
        started = await start()
      } catch (error) {
        // The twin gives the bot an interaction last: one that failed was not given.
        await store.releaseCommandAttempt(userId, attempt).catch((e) => console.error('[hub] attempt not released:', e))
        throw error
      }
      // No bot was connected to be given it: it cannot have run, so the same attempt may run again.
      if (started.delivered === 0) await store.releaseCommandAttempt(userId, attempt)
      else await store.commandAttemptStarted(userId, attempt, started.id)
      return answer(started.id, false)
    })
  }

  /**
   * Something new. Its id is kept with the attempt before it is made, so `make` is given the same id by every
   * request of the attempt: it returns what has that id, or makes what is missing of it.
   */
  async make<T>(userId: string, attempt: string | null, asked: unknown[], id: string, make: (id: string) => Promise<T>): Promise<T> {
    if (attempt === null) return make(id)
    const fingerprint = sha256(JSON.stringify(asked))
    return this.join(userId, attempt, fingerprint, 'action', async () => {
      const earlier = await this.store().claimCommandAttempt(userId, attempt, fingerprint, id)
      if (earlier && (earlier.fingerprint !== fingerprint || earlier.interactionId === null)) throw changed('action')
      return make(earlier?.interactionId ?? id)
    })
  }

  private async join<T>(userId: string, attempt: string, fingerprint: string, what: string, run: () => Promise<T>): Promise<T> {
    const key = `${userId}:${attempt}`
    const running = this.running.get(key)
    if (running) {
      if (running.fingerprint !== fingerprint) throw changed(what)
      return running.answer as Promise<T>
    }
    const answer = run()
    this.running.set(key, { fingerprint, answer })
    try {
      return await answer
    } finally {
      this.running.delete(key)
    }
  }
}

const changed = (what: string) => new HttpError(409, `This attempt was a different ${what}. Run it again as a new one.`)
