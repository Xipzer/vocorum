// Two friends as ordinary guests on somebody's hub: each sees the one server shared with him and nothing else, asked
// through every route the app has (read from the sources, so a new one is asked too) and in everything the hub tells by
// itself; and what two people on one hub do with each other works: a direct message, a voice channel, leaving, being removed.

import fs from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, expect, test } from 'vitest'
import WebSocket from 'ws'
import { Client, GatewayIntentBits } from 'discord.js'
import { P } from '../src/access.ts'
import { readSecret } from '../src/config.ts'
import { LOGIN, TestDevice, pairedDevice, startTestHub, waitFor } from './helpers.ts'

type Person = { device: TestDevice; id: string; login: string; heard: any[]; ws: WebSocket }
let t: Awaited<ReturnType<typeof startTestHub>>
let owner: TestDevice, ownerEvents: WebSocket
let sam: Person, alex: Person
let bot: Client
const asked: string[] = []
// Everything of his own carries this word; nothing a guest gets may.
const WORD = 'quillfern'
const shared = { guild: '', general: '', voice: '', message: '' }
const own: Record<string, string> = {}

const admin = async (method: string, route: string, body?: unknown) => {
  const r = await fetch(`http://127.0.0.1:${t.hub.port}${route}`, { method, headers: { authorization: `Bearer ${readSecret(t.paths.adminToken)}`, ...(body !== undefined && { 'content-type': 'application/json' }) }, body: body === undefined ? undefined : JSON.stringify(body) })
  return { status: r.status, json: await r.json().catch(() => null) as any }
}
const events = (device: TestDevice, login: string, into: any[]) => new Promise<WebSocket>((resolve) => {
  const ws = new WebSocket(`ws://127.0.0.1:${t.hub.port}/client/events`, { headers: { origin: device.origin, cookie: device.cookie!, 'tailscale-user-login': login } })
  ws.on('message', (data) => into.push(JSON.parse(String(data))))
  ws.once('open', () => resolve(ws))
})
async function guest(username: string): Promise<Person> {
  const login = `${username}@example.org`
  const invited = await admin('POST', '/admin/people', { username, guilds: [shared.guild], tailscale_login: login })
  expect(invited.status).toBe(200)
  const device = new TestDevice(t.hub, { 'tailscale-user-login': login })
  await device.pair(invited.json.code)
  const heard: any[] = []
  return { device, id: invited.json.user.id, login, heard, ws: await events(device, login, heard) }
}
const post = (d: TestDevice, channel: string, content: string, more: object = {}) => d.json(`/client/channels/${channel}/messages`, { method: 'POST', json: { content, ...more } })
const file = async (d: TestDevice, name: string, text: string) => {
  const form = new FormData()
  form.append('file', new Blob([text], { type: 'text/plain' }), name)
  return (await d.json('/client/uploads', { method: 'POST', body: form })).id as string
}

beforeAll(async () => {
  t = await startTestHub()
  owner = await pairedDevice(t.hub, `${WORD}-laptop`)
  ownerEvents = await events(owner, LOGIN, [])
  const home = t.config.guildId
  own.guild = home
  await owner.json(`/client/guilds/${home}`, { method: 'PATCH', json: { name: `Home ${WORD}` } })
  shared.guild = (await t.hub.store.addGuild('Friends')).id
  await t.hub.reload()
  const channel = async (guild: string, name: string, type = 0) => (await owner.json(`/client/guilds/${guild}/channels`, { method: 'POST', json: { name, type } })).id as string
  shared.general = (await owner.json('/client/state')).channels.find((c: any) => c.guild_id === shared.guild && c.type === 0)?.id ?? await channel(shared.guild, 'general')
  shared.voice = await channel(shared.guild, 'Lounge', 2)
  own.channel = await channel(home, `plans-${WORD}`)
  own.voice = await channel(home, `room-${WORD}`, 2)
  // In the shared server too: one channel its guests may not see.
  own.hidden = await channel(shared.guild, `hidden-${WORD}`)
  await owner.json(`/client/channels/${own.hidden}/permissions/${shared.guild}`, { method: 'PUT', json: { type: 0, allow: '0', deny: String(P.VIEW_CHANNEL) } })
  const robin = await admin('POST', '/admin/people', { username: `robin${WORD}`, guilds: [home], tailscale_login: 'robin@example.org' })
  own.person = robin.json.user.id
  const robins = new TestDevice(t.hub, { 'tailscale-user-login': 'robin@example.org' })
  await robins.pair(robin.json.code)
  own.dm = (await owner.json('/client/dms', { method: 'POST', json: { recipient_id: own.person } })).id
  await post(robins, own.dm!, `dm ${WORD}`)
  own.file = await file(owner, `${WORD}.txt`, `file ${WORD}`)
  own.message = (await post(owner, own.channel, `words ${WORD} https://example.com/${WORD}`, { attachmentIds: [own.file] })).id
  own.thread = (await owner.json(`/client/channels/${own.channel}/messages/${own.message}/threads`, { method: 'POST', json: { name: `thread ${WORD}` } })).id
  await post(owner, own.thread!, `in the thread ${WORD}`)
  await owner.json(`/client/channels/${own.channel}/pins/${own.message}`, { method: 'PUT' })
  await post(owner, own.hidden!, `hidden words ${WORD}`)
  own.role = (await owner.json(`/client/guilds/${home}/roles`, { method: 'POST', json: { name: `role ${WORD}` } })).id
  await owner.json('/client/schedules', { method: 'POST', json: { kind: 'message', channel_id: own.channel, content: `later ${WORD}`, at: Date.now() + 86_400_000 } })
  const minted = await t.hub.store.addBot(`${WORD}-pc`)
  await t.hub.reload()
  bot = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent], rest: { api: `${t.hub.localUrl}/api`, version: '10' } })
  bot.on('messageCreate', (m) => void asked.push(m.content))
  const up = new Promise<void>((r) => bot.once('clientReady', () => r()))
  await bot.login(`${minted.clientId}:${minted.secret}`)
  await up
  ;[sam, alex] = [await guest('sam'), await guest('alex')]
  // A link to one of his own channels, written where they read.
  shared.message = (await post(owner, shared.general, `welcome, see <#${own.channel}> and <@${own.person}>`)).id
}, 60_000)

afterAll(async () => {
  for (const ws of [ownerEvents, sam?.ws, alex?.ws]) ws?.terminate()
  await bot?.destroy()
  await t?.cleanup()
})

// Every address of the app in the sources, with what its parts can be.
const src = path.resolve(import.meta.dirname, '../src')
const sources = fs.readdirSync(src).filter((f) => f.endsWith('.ts')).map((f) => fs.readFileSync(path.join(src, f), 'utf8')).join('\n')
const routes = [...new Set([...sources.matchAll(/(?:pathname === |match\()'(\/client\/[^']+)'/g)].map((m) => m[1]!))].filter((r) => !r.startsWith('/client/auth/')).sort()
function* addresses(route: string, ids: Record<string, string>): Generator<string> {
  const of: Record<string, Array<string | undefined>> = {
    mid: [ids.message], user: [ids.person], role: [ids.role], target: [ids.person, ids.role], machine: [`${WORD}-pc`], m: [`${WORD}-pc`], file: [ids.file], emoji: ['%F0%9F%91%8D'],
    id: route.startsWith('/client/guilds') || route.includes('guild-icons') ? [ids.guild] : route.startsWith('/client/threads') ? [ids.thread, ids.channel] : route.startsWith('/client/channels') ? [ids.channel, ids.thread, ids.dm, ids.hidden, ids.voice] : [ids.guild, ids.channel, ids.person, ids.message, ids.file],
  }
  const part = route.split('/').find((p) => p.startsWith(':'))
  if (!part) return void (yield route)
  const values = (of[part.slice(1)] ?? ['1']).filter((v): v is string => Boolean(v))
  for (const v of values) yield* addresses(route.replace(part, v), ids)
}

test('no route the app has tells a guest a word, a name or an id of what is not shared with him', async () => {
  expect(routes.length).toBeGreaterThan(120)
  const leaks: string[] = []
  const look = async (address: string) => {
    const r = await sam.device.fetch(address)
    // The number of the server where agents ask for input: a number alone, of a server he cannot open.
    const text = (await r.text()).replace(`"input_guild_id":"${own.guild}"`, '')
    if (r.status >= 500) leaks.push(`${address} -> ${r.status}`)
    const said = new Set(address.split(/[/?=&]/))
    for (const [what, id] of Object.entries(own)) if (!said.has(id) && text.includes(id) && !text.includes(`<#${id}>`) && !text.includes(`<@${id}>`)) leaks.push(`${address} -> ${r.status} the id of his ${what}`)
    if (text.toLowerCase().includes(WORD) && !address.includes(WORD)) leaks.push(`${address} -> ${r.status} ${text.slice(Math.max(0, text.toLowerCase().indexOf(WORD) - 80), text.toLowerCase().indexOf(WORD) + 30)}`)
    if (r.ok && Object.values(own).some((id) => said.has(id)) && text.length > 2 && !/^\{"?(ok|error)/.test(text)) leaks.push(`${address} -> ${r.status} answered: ${text.slice(0, 120)}`)
  }
  for (const route of routes) for (const address of addresses(route, own)) await look(address)
  for (const q of [WORD.slice(0, 5), `in:plans`, `from:robin`, 'has:file', 'hidden', 'dm', 'words']) await look(`/client/search?q=${encodeURIComponent(q)}`)
  for (const id of [own.channel, own.hidden, own.dm]) await look(`/client/search?q=words&channel_id=${id}`)
  await look(`/attachments/${own.file}`)
  await look(`/attachments/${own.channel}/${own.file}/file.txt`)
  expect(leaks).toEqual([])
}, 120_000)

test('no change a guest sends to what is not shared with him is taken', async () => {
  const taken: string[] = []
  for (const route of routes.filter((r) => r.includes(':') && !r.startsWith('/client/docks'))) {
    for (const address of addresses(route, own)) {
      for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
        // Taking back what he himself has waiting: nothing, so nothing is done.
        if (method === 'DELETE' && address.includes('/when-uploaded/')) continue
        const r = await sam.device.fetch(address, { method, json: { content: 'from a guest', name: 'from-a-guest', username: 'eve', recipient_id: own.person, allow: String(P.ADMINISTRATOR), deny: '0', type: 1, roles: [own.role], v: 1 } })
        await r.arrayBuffer()
        // Taking something out of his own list, where it never was, is no change to anything of the owner's.
        if (method === 'DELETE' && /^\/client\/(bookmarks|favourites)\//.test(address)) continue
        if (r.status < 400 || r.status >= 500) taken.push(`${method} ${address} -> ${r.status}`)
      }
    }
  }
  expect(taken).toEqual([])
  // Nor in the shared server what is its owner's: people, roles, channels, its name.
  for (const [method, address, json] of [
    ['POST', `/client/guilds/${shared.guild}/invites`, { username: 'eve' }], ['POST', `/client/guilds/${shared.guild}/channels`, { name: 'mine' }], ['POST', `/client/guilds/${shared.guild}/roles`, { name: 'Kimaki' }],
    ['PATCH', `/client/guilds/${shared.guild}`, { name: 'Mine' }], ['PATCH', `/client/channels/${shared.general}`, { name: 'mine' }], ['DELETE', `/client/guilds/${shared.guild}/members/${alex.id}`, {}],
    ['PUT', `/client/channels/${shared.general}/permissions/${sam.id}`, { type: 1, allow: String(P.ADMINISTRATOR), deny: '0' }], ['POST', '/client/guilds', { name: 'Mine' }],
  ] as const) expect([address, (await sam.device.fetch(address, { method, json })).status >= 400]).toEqual([address, true])
  expect((await owner.json('/client/state')).channels.find((c: any) => c.id === shared.general).name).not.toBe('mine')
  // Nobody he shares no server with can be written to.
  expect((await sam.device.fetch('/client/dms', { method: 'POST', json: { recipient_id: own.person } })).status).toBe(404)
}, 120_000)

test('a guest sees which shared chat he has open, never on which device', async () => {
  const at = async (channel: string | undefined) => {
    ownerEvents.send(JSON.stringify({ op: 'focus', d: { channel_id: channel, visible: true } }))
    await waitFor(() => t.hub.events.connections().some((c) => c.channelId === channel))
    return (await sam.device.json('/client/state')).presence[t.config.ownerUserId].devices
  }
  expect(await at(shared.general)).toEqual([{ id: shared.general, name: '', channel_id: shared.general, visible: true }])
  expect(await at(own.channel)).toEqual([])
})

test('while he goes on with his own, a guest hears nothing of it', async () => {
  for (const p of [sam, alex]) p.heard.length = 0
  await post(owner, own.channel!, `new ${WORD} @everyone`)
  await post(owner, own.thread!, `new ${WORD}`)
  await post(owner, own.hidden!, `new ${WORD} @everyone <@${sam.id}>`)
  await post(owner, own.dm!, `new ${WORD}`)
  await owner.json(`/client/channels/${own.channel}/messages/${own.message}`, { method: 'PATCH', json: { content: `edited ${WORD}` } })
  await owner.json(`/client/guilds/${own.guild}/channels`, { method: 'POST', json: { name: `more-${WORD}` } })
  await owner.json(`/client/guilds/${own.guild}/roles`, { method: 'POST', json: { name: `more ${WORD}` } })
  await owner.fetch(`/client/channels/${own.channel}/typing`, { method: 'POST' })
  await (bot.channels.cache.get(own.channel!) as any)?.send(`from the agent ${WORD}`)
  const voice = await join(owner, LOGIN, own.voice!)
  const last = await post(owner, shared.general, 'and this one is for you')
  for (const p of [sam, alex]) await waitFor(() => p.heard.some((e) => e.d?.id === last.id))
  await t.hub.notifications.flush()
  voice.ws.close()
  await new Promise((r) => setTimeout(r, 300))
  for (const p of [sam, alex]) {
    const said = p.heard.map((e) => JSON.stringify(e)).filter((e) => e.toLowerCase().includes(WORD) || Object.values(own).some((id) => e.includes(id)))
    expect(said).toEqual([])
    // Named in a channel he may not see: no count, no alert.
    const state = await p.device.json('/client/state')
    expect(state.guilds.map((g: any) => g.name)).toEqual(['Friends'])
    expect(JSON.stringify(await p.device.json('/client/inbox'))).not.toMatch(new RegExp(WORD, 'i'))
  }
}, 60_000)

type Voice = { ws: WebSocket; heard: string[]; closed: Promise<number> }
async function join(d: TestDevice, login: string, channel: string): Promise<Voice> {
  const ws = new WebSocket(`ws://127.0.0.1:${t.hub.port}/client/voice?channel=${channel}`, { headers: { origin: d.origin, cookie: d.cookie!, 'tailscale-user-login': login } })
  const v: Voice = { ws, heard: [], closed: new Promise((r) => ws.once('close', (code) => r(code))) }
  ws.on('message', (data: Buffer, binary) => { if (binary) v.heard.push(data.subarray(1, 1 + data[0]!).toString('ascii')) })
  await new Promise<void>((resolve, reject) => {
    ws.once('open', () => resolve())
    ws.once('unexpected-response', (_q, r) => reject(new Error(String(r.statusCode))))
    ws.once('error', reject)
  })
  return v
}
// 20 ms of Opus: silence, which is a whole frame.
const frame = Buffer.concat([Buffer.from([0]), Buffer.from([0xf8, 0xff, 0xfe])])

test('two guests: a direct message only they read, a voice channel where they hear each other, and out again', async () => {
  const dm = await sam.device.json('/client/dms', { method: 'POST', json: { recipient_id: alex.id } })
  const sent = await post(sam.device, dm.id, 'dinner at eight?')
  await waitFor(() => alex.heard.some((e) => e.t === 'MESSAGE_CREATE' && e.d.id === sent.id))
  await post(alex.device, dm.id, 'yes')
  expect((await sam.device.json(`/client/channels/${dm.id}/messages`)).messages.map((m: any) => m.content)).toEqual(expect.arrayContaining(['dinner at eight?', 'yes']))
  // The hub's owner is not in it, for the app; what lies on his disk he can read all the same.
  expect((await owner.fetch(`/client/channels/${dm.id}/messages`)).status).toBe(404)
  expect((await owner.json('/client/search?q=dinner')).total).toBe(0)

  const [a, b] = [await join(sam.device, sam.login, shared.voice), await join(alex.device, alex.login, shared.voice)]
  await waitFor(async () => (await sam.device.json('/client/state')).voice_states.length === 2)
  const talk = setInterval(() => { a.ws.send(frame); b.ws.send(frame) }, 20)
  await waitFor(() => a.heard.includes(alex.id) && b.heard.includes(sam.id))
  clearInterval(talk)
  expect(a.heard).not.toContain(sam.id)
  await expect(join(sam.device, sam.login, own.voice!)).rejects.toThrow('404')
  await expect(join(sam.device, sam.login, own.hidden!)).rejects.toThrow('404')
  a.ws.close()
  await waitFor(async () => (await alex.device.json('/client/state')).voice_states.length === 1)

  // Removed while he is in the voice channel: out of it, out of everything, and his account with him.
  expect((await admin('DELETE', '/admin/people/alex')).status).toBe(200)
  expect(await b.closed).toBeGreaterThanOrEqual(4000)
  expect((await alex.device.fetch('/client/state')).status).toBeGreaterThanOrEqual(401)
  await waitFor(() => alex.ws.readyState === WebSocket.CLOSED)
  expect((await sam.device.json('/client/state')).voice_states).toEqual([])
}, 60_000)
