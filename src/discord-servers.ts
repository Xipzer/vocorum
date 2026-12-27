// Which of the owner's Discord servers the hub does not hold, read from his own view of Discord
// (his server list, through a one-off sign-in with the "identify guilds" scopes), not from a bot's: an
// import of "all" copies the servers that machine's bot is in, so a server only another
// machine's bot is in was never offered.
// For each missing server it says which bot that reported its own servers is already in it.
//
// Kept in the hub's folder: discord-app.json (the Discord app the sign-in uses, 0600) and
// discord-servers.json (his server list and each bot's, ids and names only; no token is kept).

import crypto from 'node:crypto'
import fs from 'node:fs'
import type http from 'node:http'
import path from 'node:path'
import type { HubPaths } from './config.ts'
import type { Hub } from './hub.ts'
import { HttpError } from './auth.ts'
import { hubUserOfDiscord } from './config.ts'
import { readJson } from './http.ts'
import { rehearsal } from './rehearsal.ts'
import { writeWhole } from './whole-file.ts'
import { cutTo } from './signs.ts'

export type ServerRef = { id: string; name: string }
export type BotServers = { bot: { id: string; name: string }; at: string; servers: ServerRef[] }
// missing: his, not in the hub. own: the hub's own (a home it made, the Admin server, one he made here).
// live-only: on Discord too, by his list or a bot's, and its history never imported. importing / stopped: an import of it is
// running / ended before every channel was complete. gaps: complete, but messages or files did not
// all arrive. complete: everything arrived. imported: its history came in an earlier import, whose
// report is gone (counts unknown).
export type ServerState = 'missing' | 'own' | 'live-only' | 'importing' | 'stopped' | 'gaps' | 'complete' | 'imported'
export type ServerRow = {
  id: string
  name: string
  icon_url: string | null
  owner: boolean | null // he owns it on Discord; null: not in his list (or his list not read yet)
  in_hub: boolean
  state: ServerState
  channels_discord: number | null // channels and threads the last import found on Discord
  channels_hub: number | null // channels and threads the hub holds
  gaps: number | null // channels whose messages did not all arrive
  files_left: number | null // files that failed to copy and can be tried again
  reach: Array<{ machine: string | null; bot: { id: string; name: string } }>
}
export type ServerInventory = { app: boolean; redirect_uri: string; checked_at: string | null; checked_as: CheckedAs | null; servers: ServerRow[] }

type GuildReport = { name: string; channels: number; threads: number; complete: number; files_failed: number; files_refused?: number; gaps: Record<string, unknown> }
export type ImportState = { report: { finished: string | null; guilds: Record<string, GuildReport> } | null; running: boolean; imported: Set<string> }

// Whose list it is: the Discord account that signed in, and whether it is one of the owner's
// (config ownerDiscordIds). With none of his accounts known, a list is kept unconfirmed.
// handle: the account's unique username (the name is the display name, which anyone can choose).
export type CheckedAs = { id: string; name: string; handle?: string | null; confirmed: boolean }
// device: the device of his that asked for the sign-in (begin), kept only here, never sent.
type Saved = { owner: { at: string; as?: CheckedAs; device?: string; servers: Array<ServerRef & { owner: boolean }> } | null; bots: Record<string, BotServers> }
type App = { client_id: string; client_secret: string }

// In /client/state features, to the hub's owner: it has the Discord app that reads his server list.
export const DISCORD_SERVERS_FEATURE = 'discord-servers'
export const CALLBACK = '/client/setup/discord-servers/callback'
export const DONE = '/settings/setup'
const STATE_MS = 10 * 60_000

const api = () => process.env['VOCORUM_DISCORD_API'] || 'https://discord.com/api/v10'
const SNOWFLAKE = /^\d{15,21}$/

function stateOf(id: string, inHub: boolean, own: boolean, onDiscord: boolean, imports: ImportState): Pick<ServerRow, 'state' | 'channels_discord' | 'gaps' | 'files_left'> {
  const none = { channels_discord: null, gaps: null, files_left: null }
  if (!inHub) return { state: 'missing', ...none }
  if (own) return { state: 'own', ...none }
  const r = imports.report?.guilds[id]
  if (!r) return { state: imports.imported.has(id) ? 'imported' : onDiscord ? 'live-only' : 'own', ...none }
  const total = r.channels + r.threads
  const counts = { channels_discord: total, gaps: Object.keys(r.gaps ?? {}).length, files_left: Math.max(0, (r.files_failed ?? 0) - (r.files_refused ?? 0)) }
  if (r.complete < total) return { state: imports.running && !imports.report?.finished ? 'importing' : 'stopped', ...counts }
  return { state: counts.gaps || counts.files_left ? 'gaps' : 'complete', ...counts }
}

// One row per server, his and the hub's, sorted by name: his servers the hub lacks first.
export function serverRows(input: {
  owner: Array<ServerRef & { owner?: boolean }> | null
  hub: Array<ServerRef & { icon: string | null }>
  bots: BotServers[]
  own: string[]
  imports: ImportState
  hubChannels: Map<string, number>
}): ServerRow[] {
  const his = new Map((input.owner ?? []).map((g) => [g.id, g]))
  const held = new Map(input.hub.map((g) => [g.id, g]))
  const ids = [...new Set([...his.keys(), ...held.keys()])]
  const rows = ids.map((id): ServerRow => {
    const h = held.get(id)
    const mine = his.get(id)
    const own = input.own.includes(id)
    const reach = input.bots.filter((b) => b.servers.some((s) => s.id === id)).map((b) => ({ machine: null, bot: b.bot }))
    return {
      id,
      name: h?.name ?? mine!.name,
      icon_url: h?.icon ? `/client/guild-icons/${id}?v=${h.icon}` : null,
      owner: mine ? mine.owner === true : null,
      in_hub: Boolean(h),
      ...stateOf(id, Boolean(h), own, Boolean(mine) || reach.length > 0, input.imports),
      channels_hub: h ? (input.hubChannels.get(id) ?? 0) : null,
      reach,
    }
  })
  const order = (r: ServerRow) => (r.in_hub ? 1 : 0)
  return rows.sort((a, b) => order(a) - order(b) || a.name.localeCompare(b.name) || a.id.localeCompare(b.id))
}

const servers = (value: unknown): ServerRef[] | null =>
  Array.isArray(value) && value.every((g) => g && typeof g.id === 'string' && SNOWFLAKE.test(g.id) && typeof g.name === 'string')
    ? value.map((g) => ({ id: g.id as string, name: cutTo(g.name as string, 100) }))
    : null

export class DiscordServers {
  private readonly states = new Map<string, { device: string; until: number }>()

  constructor(private readonly hub: Hub) {}

  private get files() {
    const root = this.hub.options.paths.root
    return { app: path.join(root, 'discord-app.json'), saved: path.join(root, 'discord-servers.json') }
  }

  get redirectUri() {
    return `${this.hub.attachmentBaseUrl.replace(/\/$/, '')}${CALLBACK}`
  }

  get ready() {
    return this.app() !== null
  }

  private app(): App | null {
    if (rehearsal()) return null
    try {
      const app = JSON.parse(fs.readFileSync(this.files.app, 'utf8')) as Partial<App>
      return typeof app.client_id === 'string' && SNOWFLAKE.test(app.client_id) && typeof app.client_secret === 'string' && app.client_secret ? (app as App) : null
    } catch {
      return null
    }
  }

  setApp(app: App) {
    if (!SNOWFLAKE.test(app.client_id) || !app.client_secret) throw new HttpError(400, 'A Discord app needs its client id and secret')
    write(this.files.app, { client_id: app.client_id, client_secret: app.client_secret })
  }

  private saved(): Saved {
    try {
      const s = JSON.parse(fs.readFileSync(this.files.saved, 'utf8')) as Saved
      return { owner: s.owner ?? null, bots: s.bots ?? {} }
    } catch {
      return { owner: null, bots: {} }
    }
  }

  async inventory(): Promise<ServerInventory> {
    const saved = this.saved()
    const { guildId, adminGuildId, homeChosen } = this.hub.options.config
    const hub = (await this.hub.store.listGuilds()).map((g) => ({ id: g.id, name: g.name, icon: g.icon }))
    const counted = await this.hub.twin.prisma.channel.groupBy({ by: ['guildId'], where: { guildId: { in: hub.map((g) => g.id) } }, _count: { _all: true } })
    const threads = await this.hub.twin.prisma.$queryRawUnsafe<Array<{ guildId: string; n: bigint | number }>>(
      'SELECT p.guildId AS guildId, count(*) AS n FROM Channel t JOIN Channel p ON p.id = t.parentId WHERE t.guildId IS NULL GROUP BY p.guildId',
    )
    const hubChannels = new Map(counted.map((c) => [c.guildId ?? '', c._count._all]))
    for (const t of threads) hubChannels.set(t.guildId, (hubChannels.get(t.guildId) ?? 0) + Number(t.n))
    const servers = serverRows({
      owner: saved.owner?.servers ?? null,
      hub,
      bots: Object.values(saved.bots),
      own: [...(homeChosen ? [] : [guildId]), ...(adminGuildId ? [adminGuildId] : [])],
      imports: await importState(this.hub.options.paths),
      hubChannels,
    })
    return { app: this.app() !== null, redirect_uri: this.redirectUri, checked_at: saved.owner?.at ?? null, checked_as: saved.owner?.as ?? null, servers }
  }


  // The address to send his browser to. The answer comes back to CALLBACK without a session (see
  // client-api.ts); the state, asked for by a signed-in device of his and used once, stands in.
  begin(device: string): { url: string } {
    const app = this.app()
    if (!app) throw new HttpError(409, 'No Discord app is set for this check')
    const now = performance.now()
    for (const [key, s] of this.states) if (s.until <= now) this.states.delete(key)
    const state = crypto.randomBytes(24).toString('base64url')
    this.states.set(state, { device, until: now + STATE_MS })
    const query = new URLSearchParams({ client_id: app.client_id, response_type: 'code', scope: 'identify guilds', redirect_uri: this.redirectUri, state, prompt: 'none' })
    return { url: `https://discord.com/oauth2/authorize?${query}` }
  }

  async finish(code: string | null, state: string | null) {
    const asked = state ? this.states.get(state) : undefined
    if (state) this.states.delete(state)
    if (!asked || asked.until <= performance.now()) throw new HttpError(400, 'This sign-in was not asked for here, or took too long')
    const app = this.app()
    if (!app || !code) throw new HttpError(400, 'Discord did not give the sign-in')
    const tokenResponse = await fetch(`${api()}/oauth2/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', authorization: `Basic ${Buffer.from(`${app.client_id}:${app.client_secret}`).toString('base64')}` },
      body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: this.redirectUri }),
      signal: AbortSignal.timeout(20_000),
    })
    const token = (await tokenResponse.json().catch(() => null)) as { access_token?: unknown } | null
    if (!tokenResponse.ok || typeof token?.access_token !== 'string') throw new HttpError(502, 'Discord did not accept the sign-in')
    const access = token.access_token
    try {
      // The address of a sign-in can be seen by someone else, who could finish it as themselves:
      // the list is kept only when the account is his.
      const me = await fetch(`${api()}/users/@me`, { headers: { authorization: `Bearer ${access}` }, signal: AbortSignal.timeout(20_000) })
      const user = (await me.json().catch(() => null)) as { id?: unknown; username?: unknown; global_name?: unknown } | null
      if (!me.ok || typeof user?.id !== 'string' || !SNOWFLAKE.test(user.id)) throw new HttpError(502, 'Discord did not say who signed in')
      const config = this.hub.options.config
      const known = (config.ownerDiscordIds ?? []).length > 0
      const confirmed = known && hubUserOfDiscord(config, user.id) === config.ownerUserId
      if (known && !confirmed) throw new HttpError(403, 'That Discord account is not the hub owner\'s')
      const shown = typeof user.global_name === 'string' && user.global_name ? user.global_name : typeof user.username === 'string' ? user.username : user.id
      const as: CheckedAs = { id: user.id, name: shown.slice(0, 100), handle: typeof user.username === 'string' ? user.username.slice(0, 40) : null, confirmed }
      const list = await fetch(`${api()}/users/@me/guilds?limit=200`, { headers: { authorization: `Bearer ${access}` }, signal: AbortSignal.timeout(20_000) })
      const body = (await list.json().catch(() => null)) as Array<{ owner?: unknown }> | null
      const found = list.ok ? servers(body) : null
      if (!found || !body) throw new HttpError(502, 'Discord did not give the server list')
      const saved = this.saved()
      write(this.files.saved, { ...saved, owner: { at: new Date().toISOString(), as, device: asked.device, servers: found.map((g, i) => ({ ...g, owner: body[i]!.owner === true })) } })
    } finally {
      // The token is only for this one read: given back at once.
      await fetch(`${api()}/oauth2/token/revoke`, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded', authorization: `Basic ${Buffer.from(`${app.client_id}:${app.client_secret}`).toString('base64')}` },
        body: new URLSearchParams({ token: access, token_type_hint: 'access_token' }),
        signal: AbortSignal.timeout(20_000),
      }).catch(() => {})
    }
  }

  // Who read the list last: the account, when, and from which of his devices (to confirm it from there only).
  readBy(): { id: string; at: string; device: string | null } | null {
    const owner = this.saved().owner
    return owner?.as ? { id: owner.as.id, at: owner.at, device: owner.device ?? null } : null
  }

  // A bot's own servers, as an import or scan on its machine read them (/admin/discord/bot-servers).
  recordBot(value: unknown) {
    const v = value as { bot?: { id?: unknown; name?: unknown }; servers?: unknown } | null
    const list = servers(v?.servers)
    if (!list || typeof v?.bot?.id !== 'string' || !SNOWFLAKE.test(v.bot.id) || typeof v.bot.name !== 'string') throw new HttpError(400, 'Expected { bot: { id, name }, servers: [{ id, name }] }')
    const saved = this.saved()
    write(this.files.saved, { ...saved, bots: { ...saved.bots, [v.bot.id]: { bot: { id: v.bot.id, name: v.bot.name.slice(0, 100) }, at: new Date().toISOString(), servers: list } } })
    return { recorded: list.length }
  }

  async handleAdmin(req: http.IncomingMessage, pathname: string) {
    if (pathname === '/admin/discord/bot-servers' && req.method === 'POST') return this.recordBot(await readJson(req))
    if (pathname === '/admin/discord/app' && req.method === 'POST') {
      const app = await readJson<Partial<App>>(req)
      this.setApp({ client_id: String(app.client_id ?? ''), client_secret: String(app.client_secret ?? '') })
      return { ok: true, redirect_uri: this.redirectUri }
    }
    if (pathname === '/admin/discord/servers' && req.method === 'GET') return this.inventory()
    return undefined
  }
}

function write(file: string, value: unknown) {
  writeWhole(file, JSON.stringify(value))
}

// What the Discord import left in the hub's folder (discord/import.ts, discord/local.ts): its
// last report, whether an import job runs now, and the servers any import ever started.
async function importState(paths: HubPaths): Promise<ImportState> {
  const { jobs, readJson } = await import('./discord/local.ts')
  const dir = path.join(paths.root, 'import')
  const report = readJson<ImportState['report']>(path.join(dir, 'report.json'), null)
  const progress = readJson<Record<string, unknown>>(path.join(dir, 'progress.json'), {})
  const running = (await jobs(paths)).some((j) => j.name === 'import' && j.running)
  return { report, running, imported: new Set(Object.keys(progress)) }
}
