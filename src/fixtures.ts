// Test fixtures: hub-made channels and categories that device test rigs type in (a thread of
// synthetic messages the rigs prove their place by). Marked, a channel or category and everything
// under it (a category's channels, their threads) leaves every list the hub sends, for everyone:
// the channel list, unread and mention counts, the inbox, search, bookmarks, notifications and
// pushes, live events of chats not open. Asked for by id it still opens (#/c/<id>): that is how a
// rig reaches it. Access.view decides it once per person (View.listed); the lists ask that.
//
// Only the hub's owner marks, and only what the hub can show it made (hub_made, written where it
// creates a channel or category; anything older or made elsewhere is refused). As a second line, a
// channel or thread that came from Discord, is copied to Discord, or belongs to a machine (its
// agents' category) is refused too.
//   GET /client/fixtures   the marks, and every channel and thread under them (owner only)
//   PUT /client/fixtures   {channel_id, fixture: true|false} (owner only)

import type http from 'node:http'
import { HttpError } from './auth.ts'
import type { Viewer } from './client-api.ts'
import type { Hub } from './hub.ts'
import { readJson } from './http.ts'
import { THREAD_TYPES } from './access.ts'

const CATEGORY = 4

export class Fixtures {
  private marked = new Set<string>()

  constructor(private readonly hub: Hub) {}

  private get db() {
    return this.hub.store.db
  }

  private get prisma() {
    return this.hub.twin.prisma
  }

  async start() {
    await this.db.execute('CREATE TABLE IF NOT EXISTS fixture_channels (channel_id TEXT PRIMARY KEY, at INTEGER NOT NULL)')
    this.marked = new Set((await this.db.execute('SELECT channel_id FROM fixture_channels')).rows.map((r) => String(r['channel_id'])))
  }

  // Marked itself (a thread is under a mark through its channel: Access.view walks down).
  has(channelId: string) {
    return this.marked.has(channelId)
  }

  // The marked channel or category and every channel and thread under it.
  private async under(id: string) {
    const top = await this.prisma.channel.findUnique({ where: { id } })
    if (!top) return []
    const children = await this.prisma.channel.findMany({ where: { parentId: id } })
    const threads = top.type === CATEGORY && children.length ? await this.prisma.channel.findMany({ where: { parentId: { in: children.map((c) => c.id) } } }) : []
    return [top, ...children, ...threads]
  }

  // Why this channel may not be a fixture, or null.
  private async refusal(id: string): Promise<string | null> {
    const channel = await this.prisma.channel.findUnique({ where: { id } })
    if (!channel || !this.hub.guildIds.has(channel.guildId ?? '')) throw new HttpError(404, 'Unknown channel')
    if (THREAD_TYPES.has(channel.type)) return 'Mark the channel the thread is in'
    const category = channel.type === CATEGORY ? channel : channel.parentId ? await this.prisma.channel.findUnique({ where: { id: channel.parentId } }) : null
    if (category && this.hub.sessions.machineOf(category.name ?? '', channel.guildId)) return `${category.name} is a machine's: its agents' channels are never fixtures`
    const all = await this.under(id)
    const ids = all.map((c) => c.id)
    const json = JSON.stringify(ids)
    // Fail closed by proof: the channel, and every channel in a category, made on the hub since it
    // kept track (hub_made). The Discord checks below stay as a second line.
    const channels = all.filter((c) => !THREAD_TYPES.has(c.type)).map((c) => c.id)
    const made = new Set((await this.db.execute({ sql: 'SELECT channel_id FROM hub_made WHERE channel_id IN (SELECT value FROM json_each(?))', args: [JSON.stringify(channels)] })).rows.map((r) => String(r['channel_id'])))
    if (channels.some((c) => !made.has(c))) return 'made before fixtures were tracked: make a new one'
    const mirrored = await this.db.execute({ sql: 'SELECT 1 FROM mirrored_channels WHERE channel_id IN (SELECT value FROM json_each(?)) LIMIT 1', args: [json] })
    const copied = await this.db.execute({ sql: 'SELECT 1 FROM thread_copies WHERE thread IN (SELECT value FROM json_each(?)) LIMIT 1', args: [json] })
    if (mirrored.rows.length || copied.rows.length) return 'It came from Discord: only a channel made on the hub can be a fixture'
    for (const c of all) if (c.type !== CATEGORY && !THREAD_TYPES.has(c.type) && (await this.hub.discordCopy.copies(c.id))) return `#${c.name ?? c.id} is copied to Discord: turn its copy off first`
    // A message from Discord, or a hub message Discord holds a copy of.
    const messages = (await this.prisma.message.findMany({ where: { channelId: { in: ids } }, select: { id: true } })).map((m) => m.id)
    for (let at = 0; at < messages.length; at += 5000) {
      const batch = JSON.stringify(messages.slice(at, at + 5000))
      const found = await this.db.execute({ sql: 'SELECT 1 FROM message_origins WHERE message_id IN (SELECT CAST(value AS INTEGER) FROM json_each(?)) OR echo_of IN (SELECT CAST(value AS INTEGER) FROM json_each(?)) LIMIT 1', args: [batch, batch] })
      if (found.rows.length) return 'It holds messages from Discord: only a channel made on the hub can be a fixture'
    }
    return null
  }

  async set(id: string, fixture: boolean) {
    if (fixture) {
      const why = await this.refusal(id)
      if (why) throw new HttpError(400, why)
      await this.db.execute({ sql: 'INSERT OR IGNORE INTO fixture_channels (channel_id, at) VALUES (?, ?)', args: [id, Date.now()] })
      this.marked.add(id)
    } else {
      await this.db.execute({ sql: 'DELETE FROM fixture_channels WHERE channel_id = ?', args: [id] })
      this.marked.delete(id)
    }
    this.hub.access.invalidate()
    // Every device fetches its lists again (web/src/store.ts ACCESS_CHANGED).
    const guildId = (await this.prisma.channel.findUnique({ where: { id }, select: { guildId: true } }))?.guildId
    if (guildId) this.hub.events.send('ACCESS_CHANGED', { guild_id: guildId }, { guildId })
    return this.list()
  }

  async list() {
    const fixtures = []
    for (const id of this.marked) {
      const all = await this.under(id)
      if (all.length) fixtures.push({ id, channels: all.map((c) => ({ id: c.id, name: c.name, type: c.type, parent_id: c.parentId, guild_id: c.guildId })) })
    }
    return { fixtures }
  }

  async handleClient(req: http.IncomingMessage, pathname: string, v: Viewer): Promise<unknown | undefined> {
    if (pathname !== '/client/fixtures') return undefined
    if (!this.hub.access.isHubOwner(v.userId)) throw new HttpError(403, 'Only the hub owner marks test fixtures')
    const method = req.method ?? 'GET'
    if (method === 'GET') return this.list()
    if (method !== 'PUT') throw new HttpError(405, 'Method not allowed')
    const body = await readJson(req)
    const id = body['channel_id']
    if (typeof id !== 'string' || !/^\d{1,20}$/.test(id)) throw new HttpError(400, 'channel_id is a channel or category id')
    if (body['fixture'] !== true && body['fixture'] !== false) throw new HttpError(400, 'fixture is true or false')
    return this.set(id, body['fixture'])
  }
}
