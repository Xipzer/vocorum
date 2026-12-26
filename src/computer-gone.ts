import type { Hub } from './hub.ts'

/** What is said of a thing that ended because its computer was removed. */
export const REMOVED = 'This computer was removed.'

// A computer that was removed says nothing more. What waits for its word (a message it owes an answer to, a job, a question)
// would wait for ever, and would be taken for another computer's that is added later by the same name.
export class GoneComputers {
  names: ReadonlySet<string> = new Set()
  private due = new Set<string>()

  constructor(private readonly hub: Hub) {}

  has(machine: string | null | undefined) {
    return !!machine && this.names.has(machine.toLowerCase())
  }

  /** The bots as they are now: of a name that has none any more, all it left is to be ended. */
  know(bots: ReadonlyArray<{ machine: string; revokedAt: number | null }>) {
    const live = new Set(bots.flatMap((b) => (b.revokedAt ? [] : [b.machine.toLowerCase()])))
    const names = new Set(bots.flatMap((b) => (live.has(b.machine.toLowerCase()) ? [] : [b.machine.toLowerCase()])))
    for (const name of new Set([...names, ...this.names])) if (names.has(name) !== this.names.has(name)) this.due.add(name)
    this.names = names
  }

  async end() {
    for (const machine of this.due) {
      if (this.names.has(machine)) {
        await this.hub.inbox.computerGone(machine)
        await this.hub.jobs.computerGone(machine)
        await this.hub.routines.computerGone(machine)
        await this.hub.secretAsks.computerGone(machine)
        await this.hub.passes.computerGone(machine)
      }
      this.hub.sessions.computerChanged(machine)
      this.due.delete(machine)
    }
  }
}
