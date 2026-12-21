// A message a bot edits into a board carrier is hidden, so the thread keeps its last chat
// message, as it does for a new carrier; a later chat message moves it on as usual.

import { once } from 'node:events'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { ChannelType, Client, GatewayIntentBits, type TextChannel } from 'discord.js'
import { BOARD_FILE } from '../src/workspace-board.ts'
import { pairedDevice, startTestHub, type TestDevice } from './helpers.ts'

let t: Awaited<ReturnType<typeof startTestHub>>
let bot: Client
let parent: TextChannel
let owner: TestDevice

const board = (v: number) => ({ name: BOARD_FILE, attachment: Buffer.from(`---\npanel: board\ntitle: Status\nv: ${v}\n---\nLocal evidence ${v}`) })
beforeAll(async () => {
  t = await startTestHub({ extensions: [] })
  const minted = await t.hub.store.addBot('board-conversion')
  await t.hub.reload()
  owner = await pairedDevice(t.hub)
  bot = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent], rest: { api: `${t.hub.localUrl}/api`, retries: 0 } })
  const ready = once(bot, 'clientReady')
  await bot.login(`${minted.clientId}:${minted.secret}`)
  await ready
  parent = await bot.guilds.cache.get(t.config.guildId)!.channels.create({ name: 'board-conversion', type: ChannelType.GuildText })
}, 55000)

afterAll(async () => {
  await bot?.destroy()
  await t?.cleanup()
})

// What a device's thread list shows for a thread: its last chat message.
async function listed(id: string) {
  const state = await owner.json('/client/state', { headers: { 'x-vocorum-state': 'v2' } })
  const row = (state.threads ?? state.checkpoint?.rows?.threads ?? []).find((c: any) => c.id === id)
  const carriers = await t.hub.boards.carriers(row?.last_message_id ? [row.last_message_id] : [])
  return { preview: row?.last_message?.content ?? null, tipIsCarrier: carriers.size > 0 }
}

test('a message edited into a board leaves the thread showing its last chat message', async () => {
  const th = await parent.threads.create({ name: 'Converted board' })
  const ordinary = await th.send('Ordinary')
  const second = await th.send('Second')
  await second.edit({ content: 'Board edit', attachments: [], files: [board(1)] })
  await t.hub.boards.settled(th.id)
  expect((await t.hub.boards.carriers([second.id])).has(second.id)).toBe(true)
  expect((await t.hub.twin.prisma.channel.findUniqueOrThrow({ where: { id: th.id } })).lastMessageId).toBe(ordinary.id)
  expect(await listed(th.id)).toEqual({ preview: 'Ordinary', tipIsCarrier: false })
  await second.edit({ content: 'Board edit', attachments: [], files: [board(2)] })
  await t.hub.boards.settled(th.id)
  expect(await listed(th.id)).toEqual({ preview: 'Ordinary', tipIsCarrier: false })
  await th.send('After the board')
  expect(await listed(th.id)).toEqual({ preview: 'After the board', tipIsCarrier: false })
})

test('a new board carrier still leaves the thread on its last chat message', async () => {
  const th = await parent.threads.create({ name: 'New board' })
  await th.send('Visible')
  await th.send({ content: 'Board', files: [board(1)] })
  await t.hub.boards.settled(th.id)
  expect(await listed(th.id)).toEqual({ preview: 'Visible', tipIsCarrier: false })
})
