// The order of a thread's message count, for clients that keep it from events. Each Hub start is a
// new epoch; within it a thread's revision is raised after each committed change to its messages,
// seen as the Twin's dispatch (events.ts), or a quiet import. Whoever hands out a count reads the
// revision first and the count after, so no revision is ever paired with a count older than its
// own change, and the highest revision always ends on the latest count. In memory only: a client
// meets a new epoch after a restart and takes the next snapshot as it comes.
//
// The count is the thread's chat messages: stored rows less a board carrier (workspace-board.ts).

import { randomUUID } from 'node:crypto'
import { P, THREAD_TYPES } from './access.ts'
import type { Hub } from './hub.ts'

export class ThreadCounts {
  readonly epoch = randomUUID()
  private last = 0
  private revisions = new Map<string, { revision: number; guild?: string }>()
  private pending = new Set<string>()

  constructor(private hub: Hub) {}

  // Strictly after the change committed.
  raise(id: string) {
    const entry = this.revisions.get(id)
    this.revisions.set(id, { revision: ++this.last, guild: entry?.guild })
    this.pending.add(id)
  }

  // One copy for a whole snapshot, taken before its first count query.
  stamps() {
    const revisions = new Map([...this.revisions].map(([id, e]) => [id, e.revision]))
    return (id: string) => ({ count_epoch: this.epoch, count_revision: revisions.get(id) ?? 0 })
  }

  forget(id: string) {
    this.revisions.delete(id)
    this.pending.delete(id)
  }
  forgetGuild(guild: string) {
    for (const [id, entry] of this.revisions) if (entry.guild === guild) this.forget(id)
  }

  // One frame per thread for everything raised so far, each count read when it is sent.
  // It waits until the event queue is idle (events.ts counted), so under steady traffic it lags.
  async publish() {
    const ids = [...this.pending]
    this.pending.clear()
    for (const id of ids) {
      const stamp = { count_epoch: this.epoch, count_revision: this.revisions.get(id)?.revision ?? 0 }
      const thread = await this.hub.twin.prisma.channel.findUnique({ where: { id }, select: { type: true, guildId: true, parentId: true, messageCount: true } })
      if (!thread || !THREAD_TYPES.has(thread.type)) {
        this.forget(id)
        continue
      }
      const entry = this.revisions.get(id)
      if (entry && thread.guildId) entry.guild = thread.guildId
      const [frame] = await this.hub.boards.withoutCarriers([{ id, guild_id: thread.guildId, parent_id: thread.parentId, message_count: thread.messageCount, ...stamp }])
      const users = new Set(this.hub.events.connections().map((c) => c.userId))
      this.hub.events.send('THREAD_COUNT', frame, { channelId: id, users, shape: async (userId) => {
        const view = await this.hub.access.view(userId)
        if (!view.listed.has(id) || !((view.channels.get(id) ?? 0n) & P.VIEW_CHANNEL)) return null
        return this.hub.access.isCurrent(view) ? frame : null
      } })
    }
  }
}
