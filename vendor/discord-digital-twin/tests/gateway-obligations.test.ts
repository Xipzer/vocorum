// A message's obligation goes to the client that owes the answer alone, in its live stream and in
// what it missed while away, and each connection is given one revision once.
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, expect, test } from 'vitest'
import WebSocket from 'ws'
import type { APIMessage } from 'discord-api-types/v10'
import { DiscordGateway, type GatewayState } from '../src/gateway.js'

const GUILD = '400000000000000001'
const CHANNEL = '400000000000000011'
const OWNER = 'owner:secret-1'
const OTHER = 'other:secret-2'

const state: GatewayState = {
  botUser: { id: '400000000000000099', username: 'bot', discriminator: '0', global_name: null, avatar: null, bot: true },
  guilds: [{ id: GUILD, apiGuild: { id: GUILD, name: 'Guild' } as GatewayState['guilds'][number]['apiGuild'], joinedAt: new Date(0).toISOString(), members: [], channels: [] }],
}

type Frame = { op: number; t?: string; d?: { id?: string; obligation?: { id: string; revision: number } } }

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

async function start() {
  server = http.createServer()
  const guilds = new Set([GUILD])
  const g = new DiscordGateway({
    httpServer: server,
    port: 0,
    loadState: async () => state,
    authorize: (token) => (token === OWNER || token === OTHER ? guilds : false),
    offlineClients: () => [[OWNER, guilds], [OTHER, guilds]],
    botUserId: state.botUser.id,
  })
  gateway = g
  await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve))
  const port = (server.address() as AddressInfo).port
  return {
    gateway: g,
    async connect(token: string) {
      const ws = new WebSocket(`ws://127.0.0.1:${port}/gateway`)
      sockets.push(ws)
      const frames: Frame[] = []
      ws.on('message', (raw) => frames.push(JSON.parse(String(raw)) as Frame))
      await expect.poll(() => frames.some((f) => f.op === 10)).toBe(true)
      ws.send(JSON.stringify({ op: 2, d: { token: `Bot ${token}`, intents: 1 << 9, properties: {} } }))
      await expect.poll(() => frames.some((f) => f.t === 'READY')).toBe(true)
      await expect.poll(() => g.clients.some((c) => c.ws.readyState === WebSocket.OPEN && c.token === token && !c.held && c.sessionId === (frames.find((f) => f.t === 'READY')!.d as { session_id?: string }).session_id)).toBe(true)
      return { ws, creates: (id: string) => frames.filter((f) => f.t === 'MESSAGE_CREATE' && f.d?.id === id) }
    },
  }
}

const message = (id: string) => ({ id, channel_id: CHANNEL, content: id }) as APIMessage
const owedTo = (token: string, revision = 1) => ({ to: (key: string) => key === token, obligation: { id: 'ob-1', revision } })

test('only the owing client is given the obligation, live and in what it missed while away', async () => {
  const hub = await start()
  const other = await hub.connect(OTHER)
  hub.gateway.broadcastMessageCreate(message('1'), GUILD, owedTo(OWNER))
  const owner = await hub.connect(OWNER)
  await expect.poll(() => owner.creates('1').length).toBe(1)
  expect(owner.creates('1')[0]!.d!.obligation).toEqual({ id: 'ob-1', revision: 1 })
  await expect.poll(() => other.creates('1').length).toBe(1)
  expect(other.creates('1')[0]!.d).not.toHaveProperty('obligation')
})

test('a connection is given one revision once; a new revision is given to it again', async () => {
  const hub = await start()
  const owner = await hub.connect(OWNER)
  hub.gateway.broadcastMessageCreate(message('2'), GUILD, owedTo(OWNER))
  await expect.poll(() => owner.creates('2').length).toBe(1)
  expect(hub.gateway.giveObligation(OWNER, message('2'), GUILD, { id: 'ob-1', revision: 1 }).given).toBe(0)
  expect(hub.gateway.giveObligation(OWNER, message('2'), GUILD, { id: 'ob-1', revision: 2 }).given).toBe(1)
  await expect.poll(() => owner.creates('2').map((f) => f.d!.obligation!.revision)).toEqual([1, 2])
  // A new connection of the same client was given nothing yet.
  const again = await hub.connect(OWNER)
  expect(hub.gateway.giveObligation(OWNER, message('2'), GUILD, { id: 'ob-1', revision: 2 }).given).toBe(1)
  await expect.poll(() => again.creates('2').length).toBe(1)
})
