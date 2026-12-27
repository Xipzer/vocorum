// The order of a thread's message count, for clients that keep it from events. Each Hub start is a
// new epoch; within it a thread's revision is raised after each committed change to its messages,
// seen as the Twin's dispatch (events.ts), or a quiet import. Whoever hands out a count reads the
// revision first and the count after, so no revision is ever paired with a count older than its
// own change, and the highest revision always ends on the latest count. In memory only: a client
// meets a new epoch after a restart and takes the next snapshot as it comes. A state says both once,
// beside its lists: in each row, a restart made all of thousands of threads new to every device.
//
// The count is the thread's chat messages: stored rows less a board carrier (workspace-board.ts).

import { randomUUID } from 'node:crypto'
import { P, THREAD_TYPES } from './access.ts'
import type { Hub } from './hub.ts'

const RECOUNT_BATCH = 100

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

  // For every count of a snapshot, taken before its first count query: what is raised later is higher.
  now() { return { epoch: this.epoch, revision: this.last } }

  // For one thread's count, taken before it is read.
  stamp(id: string) { return { count_epoch: this.epoch, count_revision: this.revisions.get(id)?.revision ?? 0 } }

  forget(id: string) {
    this.revisions.delete(id)
    this.pending.delete(id)
  }
  forgetGuild(guild: string) {
    for (const [id, entry] of this.revisions) if (entry.guild === guild) this.forget(id)
  }

  // A thread's stored count is its rows. Counts written before every write and removal kept them
  // together drifted; this sets each wrong one from its rows. Each batch is one statement, so a
  // message written meanwhile lands wholly before or after it, and one commit: a commit per thread
  // held the hub for seconds on a large store. Other work runs between batches. Only a changed count is raised and
  // sent, so a second run changes nothing. Returns the threads it corrected.
  async recount() {
    const prisma = this.hub.twin.prisma
    const types = [...THREAD_TYPES].join(',')
    // It reads the length of every thread: beside, while the hub starts. What it finds is looked at again below.
    const wrong = await this.hub.twin.readBeside<{ id: string }>(
      `SELECT c."id" FROM "Channel" c WHERE c."type" IN (${types}) AND c."messageCount" != (SELECT count(*) FROM "Message" m WHERE m."channelId" = c."id")`)
    const fixed: string[] = []
    for (let i = 0; i < wrong.length; i += RECOUNT_BATCH) {
      if (i) await new Promise((resolve) => setImmediate(resolve))
      const changed = await prisma.$queryRawUnsafe<Array<{ id: string }>>(
        `UPDATE "Channel" SET "messageCount" = (SELECT count(*) FROM "Message" m WHERE m."channelId" = "Channel"."id") WHERE "id" IN (SELECT value FROM json_each(?)) AND "messageCount" != (SELECT count(*) FROM "Message" m WHERE m."channelId" = "Channel"."id") RETURNING "id"`,
        JSON.stringify(wrong.slice(i, i + RECOUNT_BATCH).map((c) => c.id)))
      for (const { id } of changed) {
        fixed.push(id)
        this.hub.events.countChanged(id)
      }
    }
    return fixed
  }

  // One frame per thread for everything raised so far, each count read when it is sent.
  // It waits until the event queue is idle (events.ts counted), so under steady traffic it lags.
  async publish() {
    const ids = [...this.pending]
    this.pending.clear()
    for (const id of ids) {
      const stamp = this.stamp(id)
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
