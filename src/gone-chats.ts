// The chats that were deleted: which, when, and what each stood in. An alert, a link or a bookmark can lead to one days later,
// and "unavailable" then sent him looking for the fault in his link or his access. No name and no words are kept.
import type { Hub } from './hub.ts'

const DAY = 86_400_000
const KEPT_DAYS = 366

export type GoneChat = { type: number; parent_id: string | null; guild_id: string | null; at: string }

export class GoneChats {
  private unobserve?: () => void

  constructor(private readonly hub: Hub) {}

  async start() {
    const { db } = this.hub.store
    await db.execute('CREATE TABLE IF NOT EXISTS gone_chats (id TEXT PRIMARY KEY, type INTEGER NOT NULL, parent_id TEXT, guild_id TEXT, at INTEGER NOT NULL)')
    await db.execute({ sql: 'DELETE FROM gone_chats WHERE at < ?', args: [Date.now() - KEPT_DAYS * DAY] })
    this.unobserve = this.hub.twin.observeDispatches((event, data) => {
      if (event !== 'THREAD_DELETE' && event !== 'CHANNEL_DELETE') return
      const d = data as { id: string; type?: number; parent_id?: string | null; guild_id?: string | null }
      // A direct chat stands in no server: nothing leads on from it.
      if (!d.guild_id) return
      void db.execute({ sql: 'INSERT OR REPLACE INTO gone_chats (id, type, parent_id, guild_id, at) VALUES (?, ?, ?, ?, ?)', args: [d.id, d.type ?? 0, d.parent_id ?? null, d.guild_id, Date.now()] })
        .catch((error) => console.error('[gone chats]', error))
    })
  }

  stop() {
    this.unobserve?.()
  }

  async of(id: string): Promise<GoneChat | undefined> {
    const row = (await this.hub.store.db.execute({ sql: 'SELECT type, parent_id, guild_id, at FROM gone_chats WHERE id = ?', args: [id] })).rows[0]
    return row && { type: Number(row['type']), parent_id: row['parent_id'] as string | null, guild_id: row['guild_id'] as string | null, at: new Date(Number(row['at'])).toISOString() }
  }
}
