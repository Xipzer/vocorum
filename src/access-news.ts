// Whoever loses or gains something is told, whichever way it happened: Access.invalidate() is where every change passes,
// and it tells no window by itself. Someone taken out of a private thread kept it on his screen until the next reload.
//
//   access.invalidate() ─▶ a moment later, for each person with a window open: what he may open now against what his
//                          windows know ─▶ ACCESS_CHANGED to him alone, and they read their lists again
//
// What is made or deleted has its own event and is not told twice; nor is a change that sent ACCESS_CHANGED itself.
import type { Hub } from './hub.ts'

const SETTLE_MS = 250

type Known = { grants: Map<string, bigint>; there: ReadonlySet<string> }

export class AccessNews {
  private known = new Map<string, Known>()
  private timer: NodeJS.Timeout | null = null
  private there: { ids: ReadonlySet<string>; version: number } | null = null

  // `after`: runs a look once the events before it are out.
  constructor(private readonly hub: Hub, private readonly people: () => Set<string>, private readonly after: (look: () => Promise<void>) => void) {}

  changed() {
    if (this.timer || !this.known.size) return
    this.timer = setTimeout(() => {
      this.timer = null
      this.after(() => this.look())
    }, SETTLE_MS)
    this.timer.unref()
  }

  stop() {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
  }

  // His windows know what he may open now: he connected, or was told to read it again.
  async told(userId: string) {
    this.known.set(userId, await this.now(userId))
  }

  async connected(userId: string) {
    if (!this.known.has(userId)) await this.told(userId)
  }

  private async now(userId: string): Promise<Known> {
    const view = await this.hub.access.view(userId)
    if (this.there?.version !== view.version) this.there = { version: view.version, ids: new Set((await this.hub.twin.channels.all()).map((c) => c.id)) }
    return { grants: view.channels, there: this.there!.ids }
  }

  private async look() {
    const people = this.people()
    for (const [userId, before] of this.known) {
      if (!people.has(userId)) {
        this.known.delete(userId)
        continue
      }
      const now = await this.now(userId)
      this.known.set(userId, now)
      if (now.grants === before.grants) continue
      const other = new Set<string>()
      for (const [id, grant] of before.grants) if (now.there.has(id) && now.grants.get(id) !== grant) other.add(id)
      for (const id of now.grants.keys()) if (!before.grants.has(id) && before.there.has(id)) other.add(id)
      if (!other.size) continue
      const guilds = new Set((await this.hub.twin.channels.all()).filter((c) => other.has(c.id)).map((c) => c.guildId))
      for (const guild_id of guilds) this.hub.events.send('ACCESS_CHANGED', { guild_id }, { userId })
    }
  }
}
