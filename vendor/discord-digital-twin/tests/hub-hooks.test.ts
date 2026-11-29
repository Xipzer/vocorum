// Hooks a hub builds on: dispatch observers, extra HTTP/WS routes on the same
// port, an attachment store for bot uploads, and revocation that disconnects.

import http from 'node:http'
import { afterAll, beforeAll, expect, test } from 'vitest'
import WebSocket, { WebSocketServer } from 'ws'
import { AttachmentBuilder, ChannelType, Client, GatewayIntentBits, type TextChannel } from 'discord.js'
import { DigitalDiscord } from '../src/index.js'

const GUILD = '310000000000000001'
const CHANNEL = '310000000000000011'
const USER = '310000000000000021'
const TOKEN = 'client-1:secret-1'
const stored: string[] = []
const routed: Array<{ clientKey: string; authorId: string; method: string; pathname: string; body: string }> = []

const owned = new Map<string, Set<string>>()
const writes: Array<{ messageId: string; edit: boolean; clients: string[] | null }> = []
let refuse = false

let discord: DigitalDiscord
let client: Client

beforeAll(async () => {
  discord = new DigitalDiscord({
    gatewayProxy: true,
    users: [{ id: USER, username: 'owner' }],
    guild: { id: GUILD, channels: [{ id: CHANNEL, name: 'general', type: ChannelType.GuildText }] },
    storeAttachment: async ({ id, filename, data }) => {
      stored.push(`${filename}:${data.toString()}`)
      return `http://files.test/${id}/${filename}`
    },
    extension: {
      async apiRoute({ clientKey, authorId, method, pathname, body }) {
        if (!pathname.endsWith('/own-route')) return null
        try {
          routed.push({ clientKey, authorId, method, pathname, body: (await body(16)).toString() })
        } catch (error) {
          if (error instanceof Response) return error
          throw error
        }
        return Response.json({ ok: true }, { status: 201 })
      },
      interactionAudience: async ({ messageId }) => owned.get(messageId) ?? null,
      interactionMessageWrite: async (input, write) => {
        writes.push({ messageId: input.messageId, edit: input.edit, clients: input.clients && [...input.clients] })
        if (refuse) throw Response.json({ message: 'Not yours' }, { status: 403 })
        return write()
      },
      handle(req: http.IncomingMessage, res: http.ServerResponse) {
        res.writeHead(200, { 'content-type': 'text/plain' }).end(`hub ${req.url}`)
      },
      upgrade(req, socket, head) {
        if (!req.url?.startsWith('/client/events')) return false
        new WebSocketServer({ noServer: true }).handleUpgrade(req, socket, head, (ws) => ws.send('hub socket'))
        return true
      },
    },
  })
  await discord.start()
  discord.authorizeGatewayClient({ token: TOKEN, guildIds: [GUILD] })
  client = new Client({ intents: [GatewayIntentBits.Guilds], rest: { api: discord.restUrl, version: '10' } })
  const ready = new Promise<void>((resolve) => client.once('clientReady', () => resolve()))
  await client.login(TOKEN)
  await ready
})

afterAll(async () => {
  await client.destroy()
  await discord.stop()
})

test('extension serves non-/api paths and its own WebSocket; /api and /gateway are untouched', async () => {
  expect(await (await fetch(`http://127.0.0.1:${discord.port}/client/state`)).text()).toBe('hub /client/state')
  expect((await fetch(`${discord.restUrl}/v10/gateway/bot`, { headers: { authorization: `Bot ${TOKEN}` } })).status).toBe(200)
  const message = await new Promise<string>((resolve) => {
    const ws = new WebSocket(`ws://127.0.0.1:${discord.port}/client/events`)
    ws.on('message', (data) => {
      resolve(String(data))
      ws.close()
    })
  })
  expect(message).toBe('hub socket')
})

test('observers see dispatches and the bot typing; bot uploads go to the store', async () => {
  const seen: string[] = []
  const stop = discord.observeDispatches((event) => seen.push(event))
  const channel = (await client.channels.fetch(CHANNEL)) as TextChannel
  await channel.sendTyping()
  const sent = await channel.send({ content: 'file', files: [new AttachmentBuilder(Buffer.from('abc'), { name: 'a.txt' })] })
  await discord.simulateUserReaction({ channelId: CHANNEL, messageId: sent.id, userId: USER, emoji: '👍' })
  await discord.simulateThreadArchive({ channelId: (await channel.threads.create({ name: 't' })).id, archived: true })
  stop()
  await channel.send('after stop')
  expect(seen).toEqual(['TYPING_START', 'MESSAGE_CREATE', 'MESSAGE_REACTION_ADD', 'THREAD_CREATE', 'THREAD_UPDATE'])
  expect(stored).toEqual(['a.txt:abc'])
  expect(sent.attachments.first()!.url).toMatch(/^http:\/\/files\.test\/\d+\/a\.txt$/)
})

test('revoking a client token closes its gateway connection', async () => {
  const closed = new Promise<number>((resolve) => {
    const gateway = (discord as unknown as { server: { gateway: { clients: Array<{ token: string | null; ws: WebSocket }> } } }).server.gateway
    gateway.clients.find((entry) => entry.token === TOKEN)!.ws.once('close', (code: number) => resolve(code))
  })
  discord.revokeGatewayClient({ token: TOKEN })
  expect(await closed).toBe(4004)
})

test("an extension's own /api route runs after the client's credentials and scope, and others pass through", async () => {
  const OWN = 'client-3:secret-3'
  discord.authorizeGatewayClient({ token: OWN, guildIds: [GUILD] })
  const api = (path: string, init: RequestInit = {}, token = OWN) => fetch(`${discord.restUrl}/v10${path}`, { ...init, headers: { authorization: `Bot ${token}`, 'content-type': 'application/json' } })
  const answer = await api(`/channels/${CHANNEL}/own-route`, { method: 'PUT', body: '{"a":1}' })
  expect(answer.status).toBe(201); expect(await answer.json()).toEqual({ ok: true })
  expect(routed).toEqual([{ clientKey: OWN, authorId: discord.botUserId, method: 'PUT', pathname: `/api/v10/channels/${CHANNEL}/own-route`, body: '{"a":1}' }])
  // The body is read only to the size asked for.
  expect((await api(`/channels/${CHANNEL}/own-route`, { method: 'PUT', body: 'x'.repeat(17) })).status).toBe(413)
  // Credentials and route scope are checked first; anything else goes on to the twin.
  expect((await api(`/channels/${CHANNEL}/own-route`, { method: 'PUT', body: '{}' }, 'nobody:wrong')).status).toBe(401)
  expect((await api('/channels/310000000000000099/own-route', { method: 'PUT', body: '{}' })).status).toBe(404)
  expect(routed).toHaveLength(1)
  expect((await api(`/channels/${CHANNEL}`)).status).toBe(200)
})

test('a click goes only to the clients the extension names, and edits or deletes through its token ask the extension', async () => {
  const ONE = 'client-3:secret-3', TWO = 'client-4:secret-4'
  const join = async (token: string) => {
    discord.authorizeGatewayClient({ token, guildIds: [GUILD] })
    const c = new Client({ intents: [GatewayIntentBits.Guilds], rest: { api: discord.restUrl, version: '10' } })
    const ready = new Promise<void>((resolve) => c.once('clientReady', () => resolve()))
    await c.login(token)
    await ready
    return c
  }
  const first = await join(ONE), second = await join(TWO)
  const got: Array<{ who: string; token: string; application: string }> = []
  first.on('interactionCreate', (i) => got.push({ who: 'first', token: i.token, application: i.applicationId }))
  second.on('interactionCreate', (i) => got.push({ who: 'second', token: i.token, application: i.applicationId }))
  try {
    const channel = (await first.channels.fetch(CHANNEL)) as TextChannel
    const open = await channel.send('open to all'), kept = await channel.send('kept to one')
    owned.set(kept.id, new Set([ONE]))
    await discord.simulateButtonClick({ channelId: CHANNEL, userId: USER, messageId: open.id, customId: 'a' })
    await expect.poll(() => got.map((g) => g.who).sort()).toEqual(['first', 'second'])
    got.length = 0
    await discord.simulateButtonClick({ channelId: CHANNEL, userId: USER, messageId: kept.id, customId: 'a' })
    await expect.poll(() => got.length).toBe(1)
    await new Promise((resolve) => setTimeout(resolve, 100))
    expect(got.map((g) => g.who)).toEqual(['first'])
    const webhook = `${discord.restUrl}/v10/webhooks/${got[0]!.application}/${got[0]!.token}/messages/@original`
    const patch = (content: string) => fetch(webhook, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ content }) })
    refuse = true
    expect((await fetch(webhook, { method: 'DELETE' })).status).toBe(403)
    expect((await patch('x')).status).toBe(403)
    expect((await channel.messages.fetch(kept.id)).content).toBe('kept to one')
    refuse = false
    expect((await patch('edited')).status).toBe(200)
    expect((await fetch(webhook, { method: 'DELETE' })).status).toBe(204)
    const mine = { messageId: kept.id, clients: [ONE] }
    expect(writes.filter((w) => w.messageId === kept.id)).toEqual([{ ...mine, edit: false }, { ...mine, edit: true }, { ...mine, edit: true }, { ...mine, edit: false }])
  } finally {
    refuse = false
    await first.destroy()
    await second.destroy()
  }
})
