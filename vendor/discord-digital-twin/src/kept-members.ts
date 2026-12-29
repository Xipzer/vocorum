// Who is in which server, with their roles, kept in memory for as long as nobody changes it, as kept-rows.ts keeps channels.
//
// What a person may see and whom he shares a server with is asked for every person a piece of news goes to. In a server of three
// thousand each of those answers read all three thousand rows again.

import { mayKeep, watchRows, wholeTable } from './node-sqlite.js'

export type Membership = { guildId: string; userId: string; /** The ids of his roles, as JSON. */ roles: string; nick: string | null; joinedAt: Date }

export class KeptMembers {
  private rows: Map<string, Membership[]> | null = null
  // Changed since: read again as they are asked for.
  private stale = new Set<string>()
  // The people of these servers together, by the servers' ids, until anybody comes or goes.
  private together = new Map<string, ReadonlySet<string>>()
  private lists = new Map<string, readonly Membership[]>()
  private watched = false

  /** `load`: his rows, or everybody's, for as long as they cannot be kept. */
  constructor(private readonly url: string, private readonly load: (userId: string | null) => Promise<Membership[]>) {}

  private kept(): Map<string, Membership[]> | null {
    this.watched ||= watchRows(this.url, 'GuildMember', (userId) => {
      this.together.clear()
      this.lists.clear()
      if (userId === null) this.rows = null
      else this.stale.add(userId)
    }, 'userId')
    if (!this.watched || !mayKeep(this.url)) return null
    // Each of them is looked for in the whole table: many are read together.
    if (!this.rows || this.stale.size > 20) {
      const all = this.read()
      if (!all) return null
      this.rows = Map.groupBy(all, (row) => row.userId)
      this.stale.clear()
    }
    for (const userId of this.stale) {
      const his = this.read(userId)
      if (!his) return null
      if (his.length) this.rows.set(userId, his)
      else this.rows.delete(userId)
      this.stale.delete(userId)
    }
    return this.rows
  }

  private read(userId?: string) {
    const rows = wholeTable(this.url, 'GuildMember', ['guildId', 'userId', 'roles', 'nick', 'joinedAt'], userId === undefined ? undefined : { column: 'userId', value: userId }) as Membership[] | null
    return rows && rows.map((row) => ({ ...row, joinedAt: new Date(row.joinedAt) }))
  }

  /** The servers this person is in. Shared with every other caller: not to be written to. */
  async of(userId: string): Promise<readonly Membership[]> {
    const rows = this.kept()
    return rows ? rows.get(userId) ?? [] : this.load(userId)
  }

  /** The rows of a server's members, by their ids. The same list for as long as nobody comes, goes or changes. */
  async list(guildId: string): Promise<readonly Membership[]> {
    const rows = this.kept(), known = rows && this.lists.get(guildId)
    if (known) return known
    const list = (rows ? [...rows.values()].flat() : await this.load(null)).filter((row) => row.guildId === guildId).sort((a, b) => (a.userId < b.userId ? -1 : 1))
    if (rows) this.lists.set(guildId, list)
    return list
  }

  /** Everybody who is in one of these servers. */
  async in(guildIds: readonly string[]): Promise<ReadonlySet<string>> {
    const rows = this.kept(), wanted = new Set(guildIds), key = [...wanted].sort().join()
    const known = rows && this.together.get(key)
    if (known) return known
    const people = new Set((rows ? [...rows.values()].flat() : await this.load(null)).filter((row) => wanted.has(row.guildId)).map((row) => row.userId))
    if (rows) this.together.set(key, people)
    return people
  }
}
