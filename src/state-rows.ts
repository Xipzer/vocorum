// The rows of a person's last answer to GET /client/state, kept while all they are made of is still the same. A state
// names thousands of threads and few of them change from one answer to the next: a row that is the same object as before
// need not be written out again to know that a device has it (state-checkpoints.ts).
//
// A row is only ever given to who it was made for, and only for what the caller has just authorised: what it may do there is
// part of what the row is made of. What the caller did not ask for this time is forgotten.

type Kept = { of: readonly unknown[]; row: object }

/** People whose rows are kept: who came back last. */
const PEOPLE = 4

export class StateRows {
  private people = new Map<string, Map<string, Kept>>()

  /** One answer for this person. `row`: `of` is all the row is made of, each part compared by identity. `done`: it is made. */
  answer(user: string) {
    const had = this.people.get(user), now = new Map<string, Kept>()
    return {
      row: <T extends object>(id: string, of: readonly unknown[], make: () => T): T => {
        const known = had?.get(id)
        const kept = known && known.of.length === of.length && known.of.every((part, i) => part === of[i]) ? known : { of, row: make() }
        now.set(id, kept)
        return kept.row as T
      },
      done: () => {
        this.people.delete(user)
        this.people.set(user, now)
        if (this.people.size > PEOPLE) this.people.delete(this.people.keys().next().value!)
      },
    }
  }
}
