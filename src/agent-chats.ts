// Where an agent talks: in every thread, and in the channels whose computer has one conversation turned on there
// (coordinator mode, channel-coordinator.ts). Whoever would ask "is it a thread?" to know that asks here.
//
//   Kimaki ─▶ POST /hub/hello {features, chats: [channel ids]}, again at each change
//
// Kept over a restart of the hub, so the channel is not without its agent until the bot says hello again.

import { P, THREAD_TYPES } from './access.ts'
import type { Hub } from './hub.ts'

const MOST = 500

export class AgentChats {
  // Channel → the machine that said it.
  private channels = new Map<string, string>()

  constructor(private readonly hub: Hub) {}

  async start() {
    await this.hub.store.db.execute('CREATE TABLE IF NOT EXISTS agent_chats (channel TEXT PRIMARY KEY, machine TEXT NOT NULL)')
    this.channels = new Map((await this.hub.store.db.execute('SELECT channel, machine FROM agent_chats')).rows.map((r) => [String(r['channel']), String(r['machine'])]))
  }

  /** An agent talks in it: what it does, what waits and what it asks is shown there. */
  has(channel: { id: string; type: number }) {
    return THREAD_TYPES.has(channel.type) || this.channels.has(channel.id)
  }

  /** The right that writing to that agent takes. */
  right(id: string) {
    return this.channels.has(id) ? P.SEND_MESSAGES : P.SEND_MESSAGES_IN_THREADS
  }

  /** The channels among them. */
  all() {
    return [...this.channels.keys()]
  }

  machineOf(channelId: string) {
    return this.channels.get(channelId) ?? null
  }

  /** A channel that was deleted. */
  async removed(id: string) {
    if (this.channels.delete(id)) await this.hub.store.db.execute({ sql: 'DELETE FROM agent_chats WHERE channel = ?', args: [id] })
  }

  /** What a machine's Kimaki said at its hello. One from before this says nothing, and has none. */
  async hello(machine: string, said: unknown) {
    const name = machine.toLowerCase()
    const ids = (Array.isArray(said) ? said : []).filter((id): id is string => typeof id === 'string' && /^\d{1,20}$/.test(id)).slice(0, MOST)
    const rows = ids.length ? await this.hub.twin.prisma.channel.findMany({ where: { id: { in: ids }, type: 0 }, select: { id: true, guildId: true } }) : []
    const now = new Set<string>()
    const known = new Set([...this.hub.botTokens.values()].map((m) => m.toLowerCase()))
    for (const row of rows) {
      const first = this.channels.get(row.id)
      // A computer that is no longer the hub's keeps nothing.
      const other = first && known.has(first) ? first : undefined
      if (row.guildId && (!other || other === name) && this.hub.sessions.routesTo(machine, row.guildId) && (await this.hub.machineInGuild(machine, row.guildId))) now.add(row.id)
    }
    const gone = [...this.channels].filter(([id, m]) => m === name && !now.has(id)).map(([id]) => id)
    const come = [...now].filter((id) => this.channels.get(id) !== name)
    if (!gone.length && !come.length) return
    await this.hub.store.db.batch([
      ...gone.map((id) => ({ sql: 'DELETE FROM agent_chats WHERE channel = ?', args: [id] })),
      ...come.map((id) => ({ sql: 'INSERT OR REPLACE INTO agent_chats (channel, machine) VALUES (?, ?)', args: [id, name] })),
    ], 'write')
    for (const id of gone) this.channels.delete(id)
    for (const id of come) this.channels.set(id, name)
    for (const id of [...gone, ...come]) await this.hub.sessions.recompute(id)
    void this.hub.sessions.links.chatsChanged().catch((error) => console.error('[links]', error))
  }
}
