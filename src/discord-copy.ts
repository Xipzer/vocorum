// The Discord copy switch (the Private level): whether what is said in a channel or thread is also
// copied to Discord. One setting for the hub, and an override per channel or thread; a thread
// without its own follows its channel, a channel without its own follows the hub.
//
// New hubs start with the copy off. A hub that already copies Discord (it holds mirrored messages)
// starts with it on, so nothing changes for it until its owner says so. Machines read the settings
// with their bot token (GET /hub/discord-copy) and hear every change (DISCORD_COPY_UPDATE on their
// gateway connection); with the copy off their Kimaki posts nothing of the hub's to Discord. What people write on
// Discord still comes in then, except into a channel or thread that is turned off by itself.

import type http from 'node:http'
import { HttpError } from './auth.ts'
import type { Viewer } from './client-api.ts'
import type { Hub } from './hub.ts'
import { readJson } from './http.ts'
import { machineTrust } from './machine-trust.ts'

export const DISCORD_COPY_UPDATE = 'DISCORD_COPY_UPDATE'
const HUB = 'hub'

export type DiscordCopy = { hub: boolean; channels: Record<string, boolean> }

export class DiscordCopySwitch {
  private settings: DiscordCopy = { hub: false, channels: {} }
  private found = false

  constructor(private readonly hub: Hub) {}

  private get db() {
    return this.hub.store.db
  }

  async start() {
    // chosen: 0 for the hub's starting value, 1 once the owner set it.
    await this.db.execute('CREATE TABLE IF NOT EXISTS discord_copy (scope TEXT PRIMARY KEY, copy INTEGER NOT NULL, at INTEGER NOT NULL, chosen INTEGER NOT NULL DEFAULT 1)')
    const [first] = (await this.db.execute({ sql: 'SELECT copy FROM discord_copy WHERE scope = ?', args: [HUB] })).rows
    if (!first) {
      const [copies] = (await this.db.execute("SELECT 1 AS yes FROM message_origins WHERE origin = 'discord' LIMIT 1")).rows
      await this.db.execute({ sql: 'INSERT OR IGNORE INTO discord_copy (scope, copy, at, chosen) VALUES (?, ?, ?, 0)', args: [HUB, copies ? 1 : 0, Date.now()] })
    }
    await this.load()
  }

  private async load() {
    const rows = (await this.db.execute('SELECT scope, copy FROM discord_copy')).rows
    const settings: DiscordCopy = { hub: false, channels: {} }
    for (const r of rows) {
      if (r['scope'] === HUB) settings.hub = Number(r['copy']) === 1
      else settings.channels[String(r['scope'])] = Number(r['copy']) === 1
    }
    this.settings = settings
  }

  get current(): DiscordCopy {
    return { hub: this.settings.hub, channels: { ...this.settings.channels } }
  }

  // Whether this hub has anything of Discord: a machine's bot there, a message from there or the copy of one there.
  // Without it there is nowhere to copy to, and the app does not offer it.
  async there(): Promise<boolean> {
    this.found ||= (await this.db.execute('SELECT 1 AS yes FROM machine_bots UNION ALL SELECT 1 AS yes FROM message_origins LIMIT 1')).rows.length > 0
    return this.found
  }

  // What a machine's bot is told: a semi-trusted machine only the settings of channels in its own servers.
  async currentFor(machine: string): Promise<DiscordCopy> {
    const all = this.current
    if (machineTrust(this.hub.options.config, machine) === 'full') return all
    const ids = Object.keys(all.channels)
    const guilds = await this.hub.guildsOf(machine)
    const mine = await this.hub.twin.prisma.channel.findMany({ where: { id: { in: ids }, guildId: { in: guilds } }, select: { id: true } })
    return { hub: all.hub, channels: Object.fromEntries(mine.map((c) => [c.id, all.channels[c.id]!])) }
  }

  // Whether a channel or thread is copied: its own setting, else its parent's, else the hub's.
  // parentId: for a channel the hub does not have yet (a new thread), the one it will be under.
  async copies(channelId: string, parentId?: string | null): Promise<boolean> {
    const own = this.settings.channels[channelId]
    if (own !== undefined) return own
    const parent = parentId ?? (await this.hub.twin.prisma.channel.findUnique({ where: { id: channelId }, select: { parentId: true } }))?.parentId
    return (parent ? this.settings.channels[parent] : undefined) ?? this.settings.hub
  }

  // Off for the hub stops what goes out: what people write on Discord still comes in. A channel or thread turned off
  // by itself, or a thread of such a channel, takes nothing from there either.
  async refuses(channelId: string, parentId?: string | null): Promise<boolean> {
    const own = this.settings.channels[channelId]
    if (own !== undefined) return !own
    const parent = parentId ?? (await this.hub.twin.prisma.channel.findUnique({ where: { id: channelId }, select: { parentId: true } }))?.parentId
    return parent ? this.settings.channels[parent] === false : false
  }

  // copy: true or false sets it; null removes a channel's own setting (it follows again).
  async set(scope: string, copy: boolean | null) {
    if (scope === HUB && copy === null) throw new HttpError(400, 'The hub always has a setting: true or false')
    if (scope !== HUB && !(await this.hub.twin.prisma.channel.findUnique({ where: { id: scope }, select: { id: true } }))) throw new HttpError(404, 'No such channel')
    if (copy === null) await this.db.execute({ sql: 'DELETE FROM discord_copy WHERE scope = ?', args: [scope] })
    else await this.db.execute({ sql: 'INSERT INTO discord_copy (scope, copy, at, chosen) VALUES (?, ?, ?, 1) ON CONFLICT(scope) DO UPDATE SET copy = excluded.copy, at = excluded.at, chosen = 1', args: [scope, copy ? 1 : 0, Date.now()] })
    await this.load()
    for (const [key, machine] of this.hub.botTokens) this.hub.twin.sendToGatewayToken(key, DISCORD_COPY_UPDATE, await this.currentFor(machine))
    return this.current
  }

  async handleAdmin(req: http.IncomingMessage, pathname: string): Promise<unknown | undefined> {
    if (pathname !== '/admin/discord/copy' || req.method !== 'POST') return undefined
    const { copy } = await readJson<{ copy?: unknown }>(req)
    if (typeof copy !== 'boolean') throw new HttpError(400, 'copy is true or false')
    return this.set(HUB, copy)
  }

  // Only the hub owner: the copy goes through the owner's Discord bots.
  async handleClient(req: http.IncomingMessage, pathname: string, v: Viewer): Promise<unknown | undefined> {
    if (pathname !== '/client/discord-copy') return undefined
    const method = req.method ?? 'GET'
    if (method === 'GET') return this.current
    if (method !== 'PUT') throw new HttpError(405, 'Method not allowed')
    if (!this.hub.access.isHubOwner(v.userId)) throw new HttpError(403, 'Only the hub owner turns the Discord copy on or off')
    const body = await readJson(req)
    const scope = body['scope'] === HUB ? HUB : typeof body['scope'] === 'string' && /^\d{1,20}$/.test(body['scope']) ? body['scope'] : null
    if (!scope) throw new HttpError(400, "scope is 'hub' or a channel id")
    if (body['copy'] !== true && body['copy'] !== false && body['copy'] !== null) throw new HttpError(400, 'copy is true, false or null')
    return this.set(scope, body['copy'] as boolean | null)
  }
}
