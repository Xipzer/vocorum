// Events a client missed while it was away are replayed once, on the connection that receives
// them: a late Identify still gets them, and a connection that closes while it identifies
// leaves them buffered for the next one.

import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, expect, test } from 'vitest'
import WebSocket from 'ws'
import type { APIMessage } from 'discord-api-types/v10'
import { DiscordGateway, type GatewayState } from '../src/gateway.js'

const GUILD = '400000000000000001'
const CHANNEL = '400000000000000011'
const TOKEN = 'client-1:secret-1'

const state: GatewayState = {
  botUser: { id: '400000000000000099', username: 'bot', discriminator: '0', global_name: null, avatar: null, bot: true },
  guilds: [{ id: GUILD, apiGuild: { id: GUILD, name: 'Guild' } as GatewayState['guilds'][number]['apiGuild'], joinedAt: new Date(0).toISOString(), members: [], channels: [] }],
}

type Frame = { op: number; t?: string; s?: number; d?: { content?: string } }

let server: http.Server | null = null
let gateway: DiscordGateway | null = null
const sockets: WebSocket[] = []

afterEach(async () => {
  for (const ws of sockets.splice(0)) ws.terminate()
  gateway?.close()
  await new Promise((resolve) => (server ? server.close(resolve) : resolve(undefined)))
  server = null
  gateway = null
})

// A gateway in gateway-proxy mode with one registered client; loadState can be held back.
async function start({ identifyTimeoutMs, loadState = async () => state }: { identifyTimeoutMs?: number; loadState?: () => Promise<GatewayState> } = {}) {
  server = http.createServer()
  const guilds = new Set([GUILD])
  const g = new DiscordGateway({
    httpServer: server,
    port: 0,
    loadState,
    authorize: (token) => (token === TOKEN ? guilds : false),
    offlineClients: () => [[TOKEN, guilds]],
    botUserId: state.botUser.id,
    ...(identifyTimeoutMs !== undefined && { identifyTimeoutMs }),
  })
  gateway = g
  await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve))
  const port = (server.address() as AddressInfo).port
  let n = 0
  return {
    gateway: g,
    say(content: string) {
      g.broadcastMessageCreate({ id: String(++n), channel_id: CHANNEL, content } as APIMessage, GUILD)
    },
    async connect() {
      const ws = new WebSocket(`ws://127.0.0.1:${port}/gateway`)
      sockets.push(ws)
      const frames: Frame[] = []
      ws.on('message', (raw) => frames.push(JSON.parse(String(raw)) as Frame))
      const closed = new Promise<number>((resolve) => ws.once('close', (code) => resolve(code)))
      await new Promise((resolve) => ws.once('open', resolve))
      await expect.poll(() => frames.some((f) => f.op === 10)).toBe(true)
      return {
        ws,
        frames,
        closed,
        identify: () => ws.send(JSON.stringify({ op: 2, d: { token: `Bot ${TOKEN}`, intents: 1 << 9, properties: {} } })),
        messages: () => frames.filter((f) => f.t === 'MESSAGE_CREATE').map((f) => f.d?.content),
      }
    },
  }
}

const later = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

test('a bot that identifies 4.5 s after connecting, as discord.js may after a restart, gets what it missed', async () => {
  const hub = await start()
  hub.say('missed 1')
  hub.say('missed 2')
  const bot = await hub.connect()
  await later(4_500)
  expect(bot.ws.readyState).toBe(WebSocket.OPEN)
  bot.identify()
  await expect.poll(() => bot.messages()).toEqual(['missed 1', 'missed 2'])
  expect(bot.frames.find((f) => f.op === 0)?.t).toBe('READY')
}, 15_000)

test('an Identify that reaches a socket the gateway is already closing is ignored, and the missed events wait for the next connection', async () => {
  const hub = await start()
  hub.say('missed 1')
  hub.say('missed 2')
  const first = await hub.connect()
  // The gateway closes the socket (its identify timeout, say) while the bot's Identify is on its way.
  hub.gateway.clients[0]!.ws.close(4003, 'Not authenticated')
  first.identify()
  expect(await first.closed).toBe(4003)
  expect(first.frames.filter((f) => f.op === 0)).toEqual([])
  expect(hub.gateway.connectedTokens().size).toBe(0)

  const second = await hub.connect()
  second.identify()
  await expect.poll(() => second.messages()).toEqual(['missed 1', 'missed 2'])
  hub.say('live')
  await expect.poll(() => second.messages()).toEqual(['missed 1', 'missed 2', 'live'])
})

test('a connection that closes while its READY is being prepared leaves every missed event buffered, in order, for the next one', async () => {
  let release = () => {}
  let calls = 0
  const hub = await start({
    loadState: () => {
      calls++
      if (calls > 1) return Promise.resolve(state)
      return new Promise((resolve) => (release = () => resolve(state)))
    },
  })
  hub.say('missed 1')
  hub.say('missed 2')
  const first = await hub.connect()
  first.identify()
  await expect.poll(() => calls).toBe(1)
  // Said while the first connection identifies: it never gets READY, so this is missed too.
  hub.say('missed 3')
  first.ws.close(1001)
  expect(await first.closed).toBe(1001)
  hub.say('missed 4')
  release()
  await later(50)
  expect(hub.gateway.connectedTokens().size).toBe(0)

  const second = await hub.connect()
  second.identify()
  await expect.poll(() => second.messages()).toEqual(['missed 1', 'missed 2', 'missed 3', 'missed 4'])
  await later(100)
  expect(second.messages()).toEqual(['missed 1', 'missed 2', 'missed 3', 'missed 4'])

  // Delivered once: a third connection replays nothing.
  second.ws.close(1000)
  await second.closed
  const third = await hub.connect()
  third.identify()
  await expect.poll(() => third.frames.some((f) => f.t === 'GUILD_CREATE')).toBe(true)
  await later(100)
  expect(third.messages()).toEqual([])
})

test('events said while a connection identifies come after what it missed, each once, in order', async () => {
  let release = () => {}
  const hub = await start({ loadState: () => new Promise((resolve) => (release = () => resolve(state))) })
  hub.say('missed 1')
  const bot = await hub.connect()
  bot.identify()
  await later(50)
  hub.say('during 1')
  hub.say('during 2')
  release()
  await expect.poll(() => bot.messages()).toEqual(['missed 1', 'during 1', 'during 2'])
  hub.say('live')
  await expect.poll(() => bot.messages()).toEqual(['missed 1', 'during 1', 'during 2', 'live'])
  expect(bot.frames.filter((f) => f.op === 0).map((f) => f.s)).toEqual([1, 2, 3, 4, 5, 6])
})

test('a socket that never identifies is closed with 4003', async () => {
  const hub = await start({ identifyTimeoutMs: 300 })
  const quiet = await hub.connect()
  expect(await quiet.closed).toBe(4003)
})
