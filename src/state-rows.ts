// The rows of a person's last answer to GET /client/state, kept while all they are made of is still the same. A state
// names thousands of threads and few of them change from one answer to the next: a row that is the same object as before
// need not be written out again to know that a device has it (state-checkpoints.ts).
//
// A row is only ever given to who it was made for, and only for what the caller has just authorised: what it may do there is
// part of what the row is made of. What the caller did not ask for this time is forgotten.

type Kept = { of: readonly unknown[]; row: object }

/** People whose rows are kept: who came back last. */
const PEOPLE = 4
/** Lists that are kept: one for each set of servers people are in. */
const LISTS = 64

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

/** Rows that say the same to whoever may have them, as those of people: made once, not once for each who asks. A list of the very
 *  rows it had the last time is that same list again, and so what was worked out of it stands too (its pieces, state-checkpoints.ts). */
export class SharedRows {
  private rows = new WeakMap<object, Kept>()
  private lists = new Map<string, object[]>()

  /** `from`: what it is the row of, which it is forgotten with. `of`: all else it is made of, each part compared by identity. */
  row<T extends object>(from: object, of: readonly unknown[], make: () => T): T {
    const known = this.rows.get(from)
    if (known && known.of.length === of.length && known.of.every((part, i) => part === of[i])) return known.row as T
    const row = make()
    this.rows.set(from, { of, row })
    return row
  }

  /** `name`: whose list it is, by what decides who stands in it. */
  list<T extends object>(name: string, rows: T[]): T[] {
    const had = this.lists.get(name)
    this.lists.delete(name)
    const list = had && had.length === rows.length && had.every((row, i) => row === rows[i]) ? had as T[] : rows
    this.lists.set(name, list)
    if (this.lists.size > LISTS) this.lists.delete(this.lists.keys().next().value!)
    return list
  }
}
