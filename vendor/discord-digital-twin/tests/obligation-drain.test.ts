// A machine's whole backlog of unanswered messages reaches a connection at one hello, oldest first,
// in bounded batches, whether or not the bot answers along the way.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import WebSocket from 'ws'
import { ChannelType } from 'discord-api-types/v10'
import { DigitalDiscord, generateSnowflake } from '../src/index.js'
import { DiscordGateway } from '../src/gateway.js'
import { insertObligation } from '../src/obligations.js'

const GUILD = '500000000000000001'
const CHANNEL = '500000000000000011'
const USER = '500000000000000021'
const TOKEN = 'client-1:secret-1'
const MACHINE = 'laptop'

let discord: DigitalDiscord
let dir: string
const sockets: WebSocket[] = []

beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'twin-drain-'))
  discord = new DigitalDiscord({
    dbUrl: `file:${path.join(dir, 'twin.db')}`,
    gatewayProxy: true,
    users: [{ id: USER, username: 'person' }],
    guilds: [{ id: GUILD, name: 'Guild', channels: [{ id: CHANNEL, name: 'project', type: ChannelType.GuildText }] }],
    obligations: { owner: async () => null, machineOf: (key) => (key === TOKEN ? MACHINE : null) },
  })
  await discord.start()
  discord.authorizeGatewayClient({ token: TOKEN, guildIds: [GUILD] })
})

afterEach(async () => {
  vi.restoreAllMocks()
  for (const ws of sockets.splice(0)) ws.terminate()
  await discord.stop()
  fs.rmSync(dir, { recursive: true, force: true })
})

// Messages written with their obligations while the bot was away, oldest first.
async function owed(n: number) {
  const ids: string[] = []
  for (let i = 0; i < n; i += 200) {
    const part = Array.from({ length: Math.min(200, n - i) }, () => generateSnowflake())
    ids.push(...part)
    await discord.prisma.$transaction(part.flatMap((id) => [
      discord.prisma.message.create({ data: { id, channelId: CHANNEL, authorId: USER, content: id, embeds: '[]', attachments: '[]', mentions: '[]', mentionRoles: '[]' } }),
      insertObligation(discord.prisma, { id: `ob-${id}`, messageId: id, channelId: CHANNEL, authorId: USER, machine: MACHINE }),
    ]))
  }
  return ids
}

async function connect() {
  const ws = new WebSocket(discord.gatewayUrl)
  sockets.push(ws)
  const frames: Array<{ op: number; t?: string; d?: { id?: string; obligation?: { id: string; revision: number }; session_id?: string } }> = []
  ws.on('message', (raw) => frames.push(JSON.parse(String(raw))))
  await expect.poll(() => frames.some((f) => f.op === 10)).toBe(true)
  ws.send(JSON.stringify({ op: 2, d: { token: `Bot ${TOKEN}`, intents: 1 << 9, properties: {} } }))
  await expect.poll(() => frames.some((f) => f.t === 'READY')).toBe(true)
  await expect.poll(() => discord.connectedGatewayTokens().has(TOKEN)).toBe(true)
  return { ws, given: () => frames.filter((f) => f.t === 'MESSAGE_CREATE' && f.d?.obligation).map((f) => f.d!.id!) }
}

test('501 owed and each answered as it arrives: the 501st comes on the same connection, with no second hello', async () => {
  const ids = await owed(501)
  const bot = await connect()
  const answered = new Set<string>()
  const answer = async () => {
    for (const id of bot.given()) if (!answered.has(id)) {
      answered.add(id)
      await discord.obligations.settle(`ob-${id}`, 1, 'accepted', null, null)
    }
  }
  const timer = setInterval(() => void answer(), 5)
  await discord.giveOwedObligations(MACHINE, TOKEN)
  await expect.poll(() => bot.given().length, { timeout: 20_000 }).toBe(501)
  clearInterval(timer)
  expect(bot.given()).toEqual(ids)
}, 60_000)

test('501 owed and none answered: the 501st still comes on that connection', async () => {
  const ids = await owed(501)
  const bot = await connect()
  await discord.giveOwedObligations(MACHINE, TOKEN)
  await expect.poll(() => bot.given().length, { timeout: 20_000 }).toBe(501)
  expect(bot.given()).toEqual(ids)
}, 60_000)

test('1200 owed: each given once on one connection, oldest first, in bounded batches; a hello again gives nothing twice', async () => {
  const ids = await owed(1200)
  const bot = await connect()
  // The bot's socket takes nothing while a batch is given: what is kept in memory for it is one batch.
  let waiting = 0
  let most = 0
  const give = DiscordGateway.prototype.giveObligation
  vi.spyOn(DiscordGateway.prototype, 'giveObligation').mockImplementation(function (this: DiscordGateway, ...args: Parameters<typeof give>) {
    const done = give.apply(this, args)
    most = Math.max(most, ++waiting)
    const written = done.written.then(() => new Promise((resolve) => setTimeout(resolve, 60))).then(() => { waiting-- })
    return { ...done, written }
  })
  await discord.giveOwedObligations(MACHINE, TOKEN)
  await expect.poll(() => bot.given().length, { timeout: 30_000 }).toBe(1200)
  expect(bot.given()).toEqual(ids)
  expect(most).toBeGreaterThan(1)
  expect(most).toBeLessThanOrEqual(100)
  await discord.giveOwedObligations(MACHINE, TOKEN)
  await new Promise((resolve) => setTimeout(resolve, 200))
  expect(bot.given()).toHaveLength(1200)
}, 90_000)

test('a connection that closes stops the drain; the next connection is given the whole backlog from the start', async () => {
  const ids = await owed(300)
  const first = await connect()
  first.ws.terminate()
  await expect.poll(() => discord.connectedGatewayTokens().has(TOKEN)).toBe(false)
  expect(await discord.giveOwedObligations(MACHINE, TOKEN)).toBe(0)
  const second = await connect()
  await discord.giveOwedObligations(MACHINE, TOKEN)
  await expect.poll(() => second.given().length, { timeout: 20_000 }).toBe(300)
  expect(second.given()).toEqual(ids)
}, 60_000)
