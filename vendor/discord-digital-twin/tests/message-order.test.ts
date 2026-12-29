// What is told of a message comes in the order it is stored: a reader that keeps the last thing it
// was told has what is kept.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import WebSocket from 'ws'
import { ChannelType } from 'discord-api-types/v10'
import { DigitalDiscord, generateSnowflake } from '../src/index.js'
import { insertObligation } from '../src/obligations.js'

const GUILD = '500000000000000001'
const CHANNEL = '500000000000000011'
const USER = '500000000000000021'
const TOKEN = 'client-1:secret-1'
const MACHINE = 'laptop'

let discord: DigitalDiscord
let dir: string
let told: Array<{ event: string; id: string; content?: string }>
let ws: WebSocket
let frames: Array<{ event: string; id: string; content?: string }>

beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'twin-order-'))
  discord = new DigitalDiscord({
    dbUrl: `file:${path.join(dir, 'twin.db')}`,
    gatewayProxy: true,
    users: [{ id: USER, username: 'person' }],
    guilds: [{ id: GUILD, name: 'Guild', channels: [{ id: CHANNEL, name: 'project', type: ChannelType.GuildText }] }],
    obligations: { owner: async () => null, machineOf: (key) => (key === TOKEN ? MACHINE : null) },
  })
  await discord.start()
  discord.authorizeGatewayClient({ token: TOKEN, guildIds: [GUILD] })
  told = []
  discord.observeDispatches((event, data) => {
    const d = data as { id: string; content?: string }
    if (event.startsWith('MESSAGE_')) told.push({ event, id: d.id, ...(d.content !== undefined && { content: d.content }) })
  })
  frames = []
  ws = new WebSocket(discord.gatewayUrl)
  let greeted = false
  let ready = false
  ws.on('message', (raw) => {
    const f = JSON.parse(String(raw)) as { op: number; t?: string; d?: { id: string; content?: string } }
    greeted ||= f.op === 10
    ready ||= f.t === 'READY'
    if (f.t?.startsWith('MESSAGE_')) frames.push({ event: f.t, id: f.d!.id, ...(f.d!.content !== undefined && { content: f.d!.content }) })
  })
  await expect.poll(() => greeted).toBe(true)
  ws.send(JSON.stringify({ op: 2, d: { token: `Bot ${TOKEN}`, intents: 1 << 9 | 1 << 15, properties: {} } }))
  await expect.poll(() => ready && discord.connectedGatewayTokens().has(TOKEN)).toBe(true)
})

afterEach(async () => {
  vi.restoreAllMocks()
  ws.terminate()
  await discord.stop()
  fs.rmSync(dir, { recursive: true, force: true })
})

// The first call waits until it is let go; what is called after it goes on.
function holdFirst<T extends object>(on: T, name: keyof T) {
  let release = () => {}
  let reached = () => {}
  const held = new Promise<void>((resolve) => { release = resolve })
  const there = new Promise<void>((resolve) => { reached = resolve })
  const real = (on[name] as (...args: unknown[]) => Promise<unknown>).bind(on)
  let first = true
  vi.spyOn(on as Record<string, (...args: unknown[]) => unknown>, name as string).mockImplementation(async (...args) => {
    const mine = first
    first = false
    const answer = await real(...args)
    if (mine) { reached(); await held }
    return answer
  })
  return { there, release }
}

const say = (content: string) => discord.simulateUserMessage({ channelId: CHANNEL, userId: USER, content })
const edit = (messageId: string, content: string) => discord.simulateUserMessageEdit({ channelId: CHANNEL, messageId, content })
const remove = (messageId: string) => discord.simulateUserMessageDelete({ channelId: CHANNEL, messageId })
const stored = (content: string) => expect.poll(() => discord.prisma.message.findFirst({ where: { content } })).toBeTruthy()
const gone = (id: string) => expect.poll(() => discord.prisma.message.findUnique({ where: { id } })).toBeNull()
// Long enough for what does not wait to be told.
const settle = () => new Promise((resolve) => setTimeout(resolve, 150))

test('an edit in the instant after a message is stored is told after the message', async () => {
  const hold = holdFirst(discord.obligations, 'ofMessages')
  const sent = say('Old words')
  await hold.there
  const { id } = await discord.prisma.message.findFirstOrThrow({ where: { content: 'Old words' } })
  const edited = edit(id, 'New words')
  await stored('New words')
  await settle()
  hold.release()
  await Promise.all([sent, edited])
  const order = [{ event: 'MESSAGE_CREATE', id, content: 'Old words' }, { event: 'MESSAGE_UPDATE', id, content: 'New words' }]
  expect(told).toEqual(order)
  await expect.poll(() => frames).toEqual(order)
})

test('a message deleted before it was told of does not come back', async () => {
  const hold = holdFirst(discord.obligations, 'ofMessages')
  const sent = say('Gone at once')
  await hold.there
  const { id } = await discord.prisma.message.findFirstOrThrow({ where: { content: 'Gone at once' } })
  const removed = remove(id)
  await gone(id)
  await settle()
  hold.release()
  await Promise.all([sent, removed])
  expect(told.at(-1)).toEqual({ event: 'MESSAGE_DELETE', id })
  await expect.poll(() => frames.at(-1)).toEqual({ event: 'MESSAGE_DELETE', id })
})

test('of two edits the one stored last is told last', async () => {
  const { id } = await say('First')
  const hold = holdFirst(discord.prisma.user, 'findUniqueOrThrow')
  const second = edit(id, 'Second')
  await hold.there
  const third = edit(id, 'Third')
  await stored('Third')
  await settle()
  hold.release()
  await Promise.all([second, third])
  expect(told.at(-1)).toEqual({ event: 'MESSAGE_UPDATE', id, content: 'Third' })
  await expect.poll(() => frames.at(-1)).toEqual({ event: 'MESSAGE_UPDATE', id, content: 'Third' })
})

test('nothing is told of a message after its deletion', async () => {
  const { id } = await say('First')
  const hold = holdFirst(discord.prisma.user, 'findUniqueOrThrow')
  const edited = edit(id, 'Second')
  await hold.there
  const removed = remove(id)
  await gone(id)
  await settle()
  hold.release()
  await Promise.all([edited, removed])
  expect(told.at(-1)).toEqual({ event: 'MESSAGE_DELETE', id })
  await expect.poll(() => frames.at(-1)).toEqual({ event: 'MESSAGE_DELETE', id })
})

test('a thread started from a message does not bring back its words from before an edit', async () => {
  const { id } = await say('First')
  // The thread and its first member are written in one go.
  const hold = holdFirst(discord.prisma, '$transaction')
  const started = discord.simulateUserThreadFromMessage({ channelId: CHANNEL, messageId: id, userId: USER, name: 'A thread' })
  await hold.there
  await edit(id, 'Second')
  hold.release()
  await started
  expect(told.at(-1)).toEqual({ event: 'MESSAGE_UPDATE', id, content: 'Second' })
})

test('a waiting message given again to its machine has the words of an edit made meanwhile', async () => {
  const id = generateSnowflake()
  await discord.prisma.$transaction([
    discord.prisma.message.create({ data: { id, channelId: CHANNEL, authorId: USER, content: 'First', embeds: '[]', attachments: '[]', mentions: '[]', mentionRoles: '[]' } }),
    insertObligation(discord.prisma, { id: `ob-${id}`, messageId: id, channelId: CHANNEL, authorId: USER, machine: MACHINE }),
  ])
  const hold = holdFirst(discord.prisma.user, 'findUniqueOrThrow')
  const given = discord.giveOwedObligations(MACHINE, TOKEN)
  await hold.there
  const edited = edit(id, 'Second')
  await stored('Second')
  await settle()
  hold.release()
  await Promise.all([given, edited])
  await expect.poll(() => frames.map((f) => f.event).sort()).toEqual(['MESSAGE_CREATE', 'MESSAGE_UPDATE'])
  expect(frames.at(-1)).toEqual({ event: 'MESSAGE_UPDATE', id, content: 'Second' })
})

// Messages written before a stop and never told of, as the hub finds them at its start.
async function owed(...contents: string[]) {
  const ids: string[] = []
  for (const content of contents) {
    const id = generateSnowflake()
    await discord.prisma.message.create({ data: { id, channelId: CHANNEL, authorId: USER, content, embeds: '[]', attachments: '[]', mentions: '[]', mentionRoles: '[]' } })
    await discord.prisma.$executeRawUnsafe('INSERT INTO "MessageDispatch" ("messageId") VALUES (?)', id)
    ids.push(id)
  }
  return ids
}

test('a message edited or deleted while the start tells the ones before it is told as it is', async () => {
  const [, edited, deleted] = await owed('One', 'Two', 'Three')
  const hold = holdFirst(discord.obligations, 'ofMessages')
  const all = discord.announceOwed()
  await hold.there
  await edit(edited!, 'New words')
  await remove(deleted!)
  hold.release()
  expect(await all).toBe(2)
  expect(told.filter((t) => t.id === edited).at(-1)?.content).toBe('New words')
  expect(told.filter((t) => t.id === deleted).map((t) => t.event)).toEqual(['MESSAGE_DELETE'])
})

test('a message sent while the start tells what is owed is told once', async () => {
  const hold = holdFirst(discord.obligations, 'ofMessages')
  const sent = say('Sent just now')
  await hold.there
  const all = discord.announceOwed()
  await settle()
  hold.release()
  await Promise.all([sent, all])
  await settle()
  expect(frames.map((f) => f.event)).toEqual(['MESSAGE_CREATE'])
})
