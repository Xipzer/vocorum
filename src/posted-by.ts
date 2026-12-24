// The computers of the owner share the hub's bot, so a message that one computer's agent writes into another's
// channel looked like that channel's own agent wrote it. Which computer posted it is known from its token alone, and
// kept for those messages only. The names of his computers are his: `posted_by` goes to the hub's owner, to nobody else.
import type { Hub } from './hub.ts'

export class PostedBy {
  constructor(private readonly hub: Hub) {}

  async init() {
    await this.hub.store.db.execute('CREATE TABLE IF NOT EXISTS message_posters (message_id INTEGER PRIMARY KEY, machine TEXT NOT NULL)')
  }

  /** Before the message is given out, so that its event says it too. */
  async note(messageId: string, channelId: string, machine: string | undefined) {
    // A message never fails for the sake of a name.
    if (machine) await this.keep(messageId, channelId, machine).catch((error) => console.error('[posted by]', error))
  }

  private async keep(messageId: string, channelId: string, machine: string) {
    const here = await this.home(channelId)
    if (!here || here.toLowerCase() === machine.toLowerCase()) return
    await this.hub.store.db.execute({ sql: 'INSERT OR IGNORE INTO message_posters (message_id, machine) VALUES (CAST(? AS INTEGER), ?)', args: [messageId, machine] })
  }

  // As the app names a chat's agent (machineOf in store.ts): by the category, else by who works in the thread.
  private async home(channelId: string): Promise<string | null> {
    const find = (id: string) => this.hub.twin.prisma.channel.findUnique({ where: { id }, select: { type: true, name: true, parentId: true, guildId: true } })
    let at = await find(channelId)
    while (at && at.type !== 4 && at.parentId) at = await find(at.parentId)
    return (at?.type === 4 ? this.hub.sessions.machineOf(at.name ?? '', at.guildId) : null) ?? this.hub.sessions.worksIn(channelId) ?? (await this.hub.inbox.machineIn(channelId)).machine
  }

  async of(viewer: string, ids: readonly string[]): Promise<Map<string, { posted_by: string }>> {
    if (!ids.length || !this.hub.access.isHubOwner(viewer)) return new Map()
    const { rows } = await this.hub.store.db.execute({ sql: 'SELECT CAST(message_id AS TEXT) AS id, machine FROM message_posters WHERE message_id IN (SELECT CAST(value AS INTEGER) FROM json_each(?))', args: [JSON.stringify(ids)] })
    return new Map(rows.map((row) => [String(row['id']), { posted_by: String(row['machine']) }]))
  }
}
