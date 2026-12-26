// His Discord servers against the hub's, from his own view of Discord (discord-servers.ts): an
// import of "all" sees only its machine's bot, so a server only another machine's bot is in was
// never offered.

import fs from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { readSecret } from '../src/config.ts'
import { serverRows } from '../src/discord-servers.ts'
import { LOGIN, memberDevice, pairedDevice, startTestHub } from './helpers.ts'

const ID = (n: number) => `14000000000000000${String(n).padStart(2, '0')}`
const HIS = [
  { id: ID(1), name: 'Playground', owner: true },
  { id: ID(2), name: 'Workshop', owner: true },
  { id: ID(3), name: 'Friends', owner: false },
]
const CODE = 'code-from-discord'
const ACCESS = 'access-for-one-read'
// Someone else who saw his sign-in address, signed in to Discord as themselves.
const OTHER_CODE = 'code-of-another-account'
const OTHER_ACCESS = 'access-of-another-account'
const ACCOUNTS: Record<string, { id: string; username: string; global_name: string | null }> = {
  [ACCESS]: { id: ID(60), username: 'owner-account', global_name: 'Owner' },
  [OTHER_ACCESS]: { id: ID(61), username: 'someone-else', global_name: null },
}
const PLANTED = [{ id: ID(7), name: 'Your hub needs re-pairing', owner: true }]
const seen: Array<{ path: string; auth: string; body: string }> = []
let discord: http.Server
let t: Awaited<ReturnType<typeof startTestHub>>

beforeAll(async () => {
  discord = http.createServer((req, res) => {
    let body = ''
    req.on('data', (c) => (body += c))
    req.on('end', () => {
      seen.push({ path: req.url ?? '', auth: req.headers.authorization ?? '', body })
      const json = (status: number, value: unknown) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(value))
      const code = new URLSearchParams(body).get('code')
      if (req.url === '/oauth2/token') return code === CODE || code === OTHER_CODE ? json(200, { access_token: code === CODE ? ACCESS : OTHER_ACCESS, token_type: 'Bearer' }) : json(400, { error: 'invalid_grant' })
      const access = req.headers.authorization?.replace(/^Bearer /, '') ?? ''
      if (req.url === '/users/@me') return ACCOUNTS[access] ? json(200, ACCOUNTS[access]) : json(401, {})
      if (req.url === '/oauth2/token/revoke') return json(200, {})
      if (req.url?.startsWith('/users/@me/guilds')) return access === ACCESS ? json(200, HIS) : access === OTHER_ACCESS ? json(200, PLANTED) : json(401, {})
      json(404, {})
    })
  })
  await new Promise<void>((resolve) => discord.listen(0, '127.0.0.1', resolve))
  process.env['VOCORUM_DISCORD_API'] = `http://127.0.0.1:${(discord.address() as AddressInfo).port}`
  t = await startTestHub()
  await t.hub.store.ensureGuild(ID(1), 'Playground')
})

afterAll(async () => {
  delete process.env['VOCORUM_DISCORD_API']
  await t.cleanup()
  await new Promise((resolve) => discord.close(resolve))
})

const admin = (route: string, body?: unknown) =>
  fetch(`http://127.0.0.1:${t.hub.port}${route}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { authorization: `Bearer ${readSecret(t.paths.adminToken)}`, 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  }).then((r) => r.json())
// Discord sends his browser back from its own site: through his Tailscale, but no session cookie.
const callback = (query: string) => fetch(`${t.hub.localUrl}/client/setup/discord-servers/callback?${query}`, { redirect: 'manual', headers: { 'tailscale-user-login': LOGIN } })

const none = { report: null, running: false, imported: new Set<string>() }
const report = (guilds: Record<string, { channels: number; threads: number; complete: number; files_failed?: number; gaps?: Record<string, unknown> }>, finished: string | null = '2026-12-20T00:00:00Z') => ({
  finished,
  guilds: Object.fromEntries(Object.entries(guilds).map(([id, g]) => [id, { name: id, files_failed: 0, gaps: {}, ...g }])),
})

test('one row per server, his and the hub\'s, with what the import left', () => {
  const bot = { id: ID(50), name: 'other-bot' }
  const hub = [ID(1), ID(4), ID(5), ID(6), ID(7), ID(8), ID(9)].map((id, i) => ({ id, name: ['Playground', 'Live', 'Running', 'Halted', 'Holes', 'Old', 'Home'][i]!, icon: id === ID(1) ? 'abc' : null }))
  const imports = {
    report: report({ [ID(1)]: { channels: 3, threads: 2, complete: 5 }, [ID(5)]: { channels: 4, threads: 0, complete: 1 }, [ID(6)]: { channels: 4, threads: 0, complete: 1 }, [ID(7)]: { channels: 2, threads: 1, complete: 3, files_failed: 2, gaps: { [ID(70)]: {} } } }, null),
    running: true,
    imported: new Set([ID(8)]),
  }
  const rows = serverRows({ owner: HIS, hub, bots: [{ bot, at: '', servers: [{ id: ID(2), name: 'Workshop' }, { id: ID(4), name: 'Live' }] }], own: [ID(9)], imports, hubChannels: new Map([[ID(1), 5], [ID(7), 3]]) })
  const by = Object.fromEntries(rows.map((r) => [r.name, r]))
  expect(rows.map((r) => r.name)).toEqual(['Friends', 'Workshop', 'Halted', 'Holes', 'Home', 'Live', 'Old', 'Playground', 'Running'])
  expect(by['Workshop']).toEqual({ id: ID(2), name: 'Workshop', icon_url: null, owner: true, in_hub: false, state: 'missing', channels_discord: null, channels_hub: null, gaps: null, files_left: null, reach: [{ machine: null, bot }] })
  expect(by['Friends']).toMatchObject({ owner: false, state: 'missing', reach: [] })
  expect(by['Playground']).toEqual({ id: ID(1), name: 'Playground', icon_url: `/client/guild-icons/${ID(1)}?v=abc`, owner: true, in_hub: true, state: 'complete', channels_discord: 5, channels_hub: 5, gaps: 0, files_left: 0, reach: [] })
  expect(by['Home']).toMatchObject({ owner: null, state: 'own' })
  expect(by['Live']).toMatchObject({ state: 'live-only', channels_discord: null, channels_hub: 0 })
  expect(by['Old']).toMatchObject({ state: 'imported' })
  expect(by['Holes']).toMatchObject({ state: 'gaps', gaps: 1, files_left: 2, channels_hub: 3 })
  // Not complete: importing while an import job runs on an unfinished report; stopped otherwise.
  expect([by['Running']!.state, by['Halted']!.state]).toEqual(['importing', 'importing'])
  const after = serverRows({ owner: null, hub, bots: [], own: [], imports: { ...imports, running: false }, hubChannels: new Map() })
  expect(after.find((r) => r.id === ID(5))).toMatchObject({ state: 'stopped', channels_discord: 4, owner: null })
  // One he made here is on no list of Discord's: there is no history to bring over.
  const states = (owner: typeof HIS | null, bots: Array<{ bot: typeof bot; at: string; servers: Array<{ id: string; name: string }> }>) => serverRows({ owner, hub, bots, own: [], imports: none, hubChannels: new Map() }).filter((r) => r.in_hub).map((r) => `${r.name}: ${r.state}`)
  expect(states(null, []).filter((s) => !s.endsWith(': own'))).toEqual([])
  expect(states([{ id: ID(4), name: 'Live', owner: true }], [{ bot, at: '', servers: [{ id: ID(7), name: 'Holes' }] }]).filter((s) => !s.endsWith(': own'))).toEqual(['Holes: live-only', 'Live: live-only'])
})

test('his own sign-in lists every server of his the hub does not hold, and which bot is in it', async () => {
  const phone = await pairedDevice(t.hub)
  expect(await phone.json('/client/setup/discord-servers')).toMatchObject({ app: false, checked_at: null })
  expect((await phone.fetch('/client/setup/discord-servers/check', { method: 'POST', json: {} })).status).toBe(409)

  expect(await admin('/admin/discord/app', { client_id: ID(40), client_secret: 'app-secret' })).toEqual({ ok: true, redirect_uri: `${t.hub.attachmentBaseUrl}/client/setup/discord-servers/callback` })
  expect(fs.statSync(`${t.paths.root}/discord-app.json`).mode & 0o077).toBe(0)
  expect(await admin('/admin/discord/bot-servers', { bot: { id: ID(51), name: 'office-bot' }, servers: [{ id: ID(1), name: 'Playground' }, { id: ID(3), name: 'Friends' }] })).toEqual({ recorded: 2 })

  const { url } = await phone.json<{ url: string }>('/client/setup/discord-servers/check', { method: 'POST', json: {} })
  const asked = new URL(url)
  expect([asked.origin + asked.pathname, asked.searchParams.get('scope'), asked.searchParams.get('client_id'), asked.searchParams.get('redirect_uri')]).toEqual([
    'https://discord.com/oauth2/authorize', 'identify guilds', ID(40), `${t.hub.attachmentBaseUrl}/client/setup/discord-servers/callback`,
  ])
  const state = asked.searchParams.get('state')!
  // His Discord account, as the hub knows it.
  t.hub.options.config.ownerDiscordIds = [ID(60)]

  // A state the hub did not give, or a wrong code, writes nothing.
  expect((await callback(`code=${CODE}&state=made-up`)).headers.get('location')).toBe('/settings/setup?discord_servers=failed')
  const done = await callback(`code=${CODE}&state=${state}`)
  expect([done.status, done.headers.get('location')]).toEqual([303, '/settings/setup?discord_servers=ok'])
  // Used once.
  expect((await callback(`code=${CODE}&state=${state}`)).headers.get('location')).toBe('/settings/setup?discord_servers=failed')

  const inventory = await phone.json('/client/setup/discord-servers')
  expect(inventory.checked_at).toEqual(expect.any(String))
  expect(inventory.checked_as).toEqual({ id: ID(60), name: 'Owner', handle: 'owner-account', confirmed: true })
  const row = (id: string) => inventory.servers.find((r: { id: string }) => r.id === id)
  expect(inventory.servers.filter((r: { state: string }) => r.state === 'missing').map((r: { name: string }) => r.name)).toEqual(['Friends', 'Workshop'])
  expect(row(ID(3))).toMatchObject({ owner: false, reach: [{ machine: null, bot: { id: ID(51), name: 'office-bot' } }] })
  expect(row(ID(2))).toMatchObject({ owner: true, reach: [] })
  expect(row(ID(1))).toMatchObject({ in_hub: true, owner: true, state: 'live-only' })
  expect(row(t.config.guildId)).toMatchObject({ in_hub: true, owner: null, state: 'own' })
  expect(await admin('/admin/discord/servers')).toEqual(inventory)

  // The token Discord gave was for that one read: revoked at once, and kept nowhere.
  expect(seen.filter((s) => s.path === '/oauth2/token/revoke').map((s) => new URLSearchParams(s.body).get('token'))).toEqual([ACCESS])
  for (const file of fs.readdirSync(t.paths.root).filter((f) => f.startsWith('discord-'))) expect(fs.readFileSync(`${t.paths.root}/${file}`, 'utf8')).not.toContain(ACCESS)
})

test('only the hub owner checks his servers', async () => {
  const { device } = await memberDevice(t.hub, 'guest')
  expect((await device.fetch('/client/setup/discord-servers')).status).toBe(403)
  expect((await device.fetch('/client/setup/discord-servers/check', { method: 'POST', json: {} })).status).toBe(403)
})

test('a sign-in by another Discord account does not replace his list', async () => {
  const phone = await pairedDevice(t.hub)
  const before = await phone.json('/client/setup/discord-servers')
  const ask = async () => new URL((await phone.json<{ url: string }>('/client/setup/discord-servers/check', { method: 'POST', json: {} })).url).searchParams.get('state')!
  // His sign-in address seen by someone else, who completes it as themselves.
  const revoked = seen.filter((s) => s.path === '/oauth2/token/revoke').length
  expect((await callback(`code=${OTHER_CODE}&state=${await ask()}`)).headers.get('location')).toBe('/settings/setup?discord_servers=failed')
  expect(await phone.json('/client/setup/discord-servers')).toEqual(before)
  expect(seen.filter((s) => s.path === '/oauth2/token/revoke').map((s) => new URLSearchParams(s.body).get('token')).slice(revoked)).toEqual([OTHER_ACCESS])

  // A hub that knows none of his Discord accounts keeps the list, saying whose it is, unconfirmed.
  t.hub.options.config.ownerDiscordIds = []
  expect((await callback(`code=${OTHER_CODE}&state=${await ask()}`)).headers.get('location')).toBe('/settings/setup?discord_servers=ok')
  expect((await phone.json('/client/setup/discord-servers')).checked_as).toEqual({ id: ID(61), name: 'someone-else', handle: 'someone-else', confirmed: false })
})
