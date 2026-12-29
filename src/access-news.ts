// Whoever loses or gains something is told, whichever way it happened: Access.invalidate() is where every change passes,
// and it tells no window by itself. Someone taken out of a private thread kept it on his screen until the next reload.
//
//   access.invalidate() ─▶ a moment later, for each person with a window open: what he may open now against what his
//                          windows know ─▶ ACCESS_CHANGED to him alone, and they read their lists again
//
// What is made has its own event, and who got it is not told twice (made); who was put in a moment after it was made is.
// What is deleted has one too, and a change that sent ACCESS_CHANGED itself is known.
import type { Hub } from './hub.ts'

const SETTLE_MS = 250

type Known = { grants: Map<string, bigint>; made: Set<string>; /** Deleted since: it is still on his screen until he hears of it. */ gone: Set<string> }

export class AccessNews {
  private known = new Map<string, Known>()
  private timer: NodeJS.Timeout | null = null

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

  // His windows were sent the event of a chat that was just made.
  made(userId: string, chat: string) {
    this.known.get(userId)?.made.add(chat)
  }

  // `only`: no other window of his was open. What was made or changed while he was away he reads now with everything
  // else; held against what he knew before, it was told to him as a change, and he read all his lists a second time.
  async connected(userId: string, only: boolean) {
    if (only) this.known.delete(userId)
    if (!this.known.has(userId)) await this.told(userId)
  }

  private async now(userId: string): Promise<Known> {
    return { grants: (await this.hub.access.view(userId)).listed, made: new Set(), gone: new Set() }
  }

  /** Whether his windows show this chat. What he may open says no more of one that is deleted: with its threads, or the
   *  channels of a category, his rights were worked out anew before its own turn came, and nobody was told that it went. */
  shows(userId: string, chat: string) {
    const known = this.known.get(userId)
    return Boolean(known && (known.grants.has(chat) || known.made.has(chat) || known.gone.has(chat)))
  }

  private async look() {
    const all = await this.hub.twin.channels.all(), there = new Set(all.map((c) => c.id))
    const guildOf = new Map(all.flatMap((c) => (c.guildId ? [[c.id, c.guildId] as const] : [])))
    for (const [userId, before] of this.known) {
      // Asked at each one: who connected while this look waited is there, and what his windows know stays.
      if (!this.people().has(userId)) {
        this.known.delete(userId)
        continue
      }
      const now = await this.now(userId)
      // He came back meanwhile, or was told: what his windows know is newer than this look.
      if (this.known.get(userId) !== before) continue
      this.known.set(userId, now)
      for (const id of [...before.grants.keys(), ...before.made, ...before.gone]) if (!there.has(id)) now.gone.add(id)
      if (now.grants === before.grants) continue
      const guilds = new Set<string>()
      for (const id of new Set([...before.grants.keys(), ...before.made, ...now.grants.keys()])) {
        const guild = guildOf.get(id)
        if (!guild) continue
        const told = before.grants.get(id) ?? (before.made.has(id) ? now.grants.get(id) ?? 0n : undefined)
        if (told !== now.grants.get(id)) guilds.add(guild)
      }
      for (const guild_id of guilds) this.hub.events.send('ACCESS_CHANGED', { guild_id }, { userId })
    }
  }
}
