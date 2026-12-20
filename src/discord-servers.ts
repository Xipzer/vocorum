// Which of the owner's Discord servers the hub does not hold, read from his own view of Discord
// (his server list, through a one-off sign-in with the "identify guilds" scopes), not from a bot's: an
// import of "all" copies the servers that machine's bot is in, so a server only another
// machine's bot is in was never offered (20 Dec: one such server was missed).
// For each missing server it says which bot that reported its own servers is already in it.
//
// Kept in the hub's folder: discord-app.json (the Discord app the sign-in uses, 0600) and
// discord-servers.json (his server list and each bot's, ids and names only; no token is kept).

import crypto from 'node:crypto'
import fs from 'node:fs'
import type http from 'node:http'
import path from 'node:path'
import type { Hub } from './hub.ts'
import { HttpError } from './auth.ts'
import { hubUserOfDiscord } from './config.ts'
import { readJson } from './http.ts'

export type ServerRef = { id: string; name: string }
export type BotServers = { bot: { id: string; name: string }; at: string; servers: ServerRef[] }
export type MissingServer = ServerRef & { owner: boolean; reachable_by: Array<{ id: string; name: string }> }
export type ServerInventory = {
  app: boolean
  redirect_uri: string
  checked_at: string | null
  checked_as: { id: string; name: string; confirmed: boolean } | null
  missing: MissingServer[]
  in_hub: ServerRef[]
  hub_only: Array<ServerRef & { own: boolean }>
}

// Whose list it is: the Discord account that signed in, and whether it is one of the owner's
// (config ownerDiscordIds). With none of his accounts known, a list is kept unconfirmed.
export type CheckedAs = { id: string; name: string; confirmed: boolean }
type Saved = { owner: { at: string; as?: CheckedAs; servers: Array<ServerRef & { owner: boolean }> } | null; bots: Record<string, BotServers> }
type App = { client_id: string; client_secret: string }

export const CALLBACK = '/client/setup/discord-servers/callback'
export const DONE = '/settings/setup'
const STATE_MS = 10 * 60_000

const api = () => process.env['VOCORUM_DISCORD_API'] || 'https://discord.com/api/v10'
const SNOWFLAKE = /^\d{15,21}$/

// His servers against the hub's, and for each one missing the bots that said they are in it.
export function compareServers(owner: Array<ServerRef & { owner?: boolean }>, hub: ServerRef[], bots: BotServers[], own: string[] = []) {
  const held = new Set(hub.map((g) => g.id))
  const his = new Set(owner.map((g) => g.id))
  const byName = (a: ServerRef, b: ServerRef) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id)
  return {
    missing: owner
      .filter((g) => !held.has(g.id))
      .map((g) => ({ id: g.id, name: g.name, owner: g.owner === true, reachable_by: bots.filter((b) => b.servers.some((s) => s.id === g.id)).map((b) => b.bot) }))
      .sort(byName),
    in_hub: owner.filter((g) => held.has(g.id)).map((g) => ({ id: g.id, name: g.name })).sort(byName),
    hub_only: hub.filter((g) => !his.has(g.id)).map((g) => ({ id: g.id, name: g.name, own: own.includes(g.id) })).sort(byName),
  }
}

const servers = (value: unknown): ServerRef[] | null =>
  Array.isArray(value) && value.every((g) => g && typeof g.id === 'string' && SNOWFLAKE.test(g.id) && typeof g.name === 'string')
    ? value.map((g) => ({ id: g.id as string, name: (g.name as string).slice(0, 100) }))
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

  private app(): App | null {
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
    const { guildId, adminGuildId } = this.hub.options.config
    const hub = (await this.hub.store.listGuilds()).map((g) => ({ id: g.id, name: g.name }))
    const compared = compareServers(saved.owner?.servers ?? [], hub, Object.values(saved.bots), [guildId, ...(adminGuildId ? [adminGuildId] : [])])
    return { app: this.app() !== null, redirect_uri: this.redirectUri, checked_at: saved.owner?.at ?? null, checked_as: saved.owner?.as ?? null, ...(saved.owner ? compared : { missing: [], in_hub: [], hub_only: compared.hub_only }) }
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
      const as: CheckedAs = { id: user.id, name: shown.slice(0, 100), confirmed }
      const list = await fetch(`${api()}/users/@me/guilds?limit=200`, { headers: { authorization: `Bearer ${access}` }, signal: AbortSignal.timeout(20_000) })
      const body = (await list.json().catch(() => null)) as Array<{ owner?: unknown }> | null
      const found = list.ok ? servers(body) : null
      if (!found || !body) throw new HttpError(502, 'Discord did not give the server list')
      const saved = this.saved()
      write(this.files.saved, { ...saved, owner: { at: new Date().toISOString(), as, servers: found.map((g, i) => ({ ...g, owner: body[i]!.owner === true })) } })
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
  const temp = `${file}.${process.pid}.tmp`
  fs.writeFileSync(temp, JSON.stringify(value), { mode: 0o600 })
  fs.renameSync(temp, file)
}
