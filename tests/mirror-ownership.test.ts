// An import only ever updates its own copy of a message: never a message typed in the hub or sent
// by a bot, and never one in another channel. The rest of its batch still lands; the refused ids
// are named in the answer, as one message's PUT is refused with 409.

import { once } from 'node:events'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { ChannelType, Client, GatewayIntentBits, type TextChannel } from 'discord.js'
import { startTestHub } from './helpers.ts'

let t: Awaited<ReturnType<typeof startTestHub>>
let bot: Client
let parent: TextChannel

function incoming(channel_id: string, n: number, content = `Import ${n}`) {
  const ms = Date.UTC(2026, 10, 3, 11, 0, n)
  return { channel_id, id: String((BigInt(ms) - 1420070400000n) << 22n), timestamp: new Date(ms).toISOString(),
    author: { id: '910000000000000009', username: 'fixture-writer' }, content, edited_timestamp: null as string | null, pinned: false }
}

beforeAll(async () => {
  t = await startTestHub({ extensions: [] })
  const minted = await t.hub.store.addBot('ownership')
  await t.hub.reload()
  bot = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent], rest: { api: `${t.hub.localUrl}/api`, retries: 0 } })
  const ready = once(bot, 'clientReady')
  await bot.login(`${minted.clientId}:${minted.secret}`)
  await ready
  parent = await bot.guilds.cache.get(t.config.guildId)!.channels.create({ name: 'ownership', type: ChannelType.GuildText })
}, 55000)

afterAll(async () => {
  await bot?.destroy()
  await t?.cleanup()
})

const thread = async (name: string) => (await parent.threads.create({ name })).id
const stored = (id: string) => t.hub.twin.prisma.message.findUniqueOrThrow({ where: { id } })

test('an import does not overwrite a message sent in the hub, and the rest of its batch lands', async () => {
  const room = await thread('hub message')
  const sent = await (await bot.channels.fetch(room) as TextChannel).send('Typed here')
  const fresh = incoming(room, 1)
  const answer = await t.hub.mirror.bulk([{ ...incoming(room, 0, 'Imported over it'), id: sent.id }, fresh])
  expect(answer).toMatchObject({ messages: 2, created: 1, updated: 0, refused: [sent.id] })
  expect(await stored(sent.id)).toMatchObject({ channelId: room, content: 'Typed here' })
  expect(await stored(fresh.id)).toMatchObject({ channelId: room, content: 'Import 1' })
  await expect(t.hub.mirror.message(null, { ...incoming(room, 0, 'Imported over it'), id: sent.id }, { quiet: true })).rejects.toMatchObject({ status: 409 })
})

test('an import does not move or overwrite a copy that is in another channel', async () => {
  const [first, second] = [await thread('first place'), await thread('second place')]
  const m = incoming(first, 2)
  await t.hub.mirror.bulk([m])
  const answer = await t.hub.mirror.bulk([{ ...m, channel_id: second, content: 'Elsewhere' }])
  expect(answer).toMatchObject({ messages: 1, created: 0, updated: 0, refused: [m.id] })
  expect(await stored(m.id)).toMatchObject({ channelId: first, content: 'Import 2' })
})

test('its own copy in its own channel is still updated', async () => {
  const room = await thread('own copy')
  const m = incoming(room, 3)
  await t.hub.mirror.bulk([m])
  const answer = await t.hub.mirror.bulk([{ ...m, content: 'Edited', edited_timestamp: new Date(Date.UTC(2026, 10, 3, 12)).toISOString() }])
  expect(answer).toMatchObject({ messages: 1, created: 0, updated: 1 })
  expect(answer).not.toHaveProperty('refused')
  expect(await stored(m.id)).toMatchObject({ channelId: room, content: 'Edited' })
})

test('an import that is cut off lands when it runs again', async () => {
  const room = await thread('cut off')
  // The hub stops while it records whose messages these are, then while it stores the messages.
  for (const [n, cut] of [() => vi.spyOn(t.hub.store.db, 'batch'), () => vi.spyOn(t.hub.twin.prisma, '$transaction')].entries()) {
    const m = incoming(room, 10 + n)
    const stopped = cut().mockRejectedValueOnce(new Error('stopped'))
    await expect(t.hub.mirror.bulk([m])).rejects.toThrow('stopped')
    stopped.mockRestore()
    const again = await t.hub.mirror.bulk([m])
    expect(again).toMatchObject({ messages: 1 })
    expect(again).not.toHaveProperty('refused')
    expect(await stored(m.id)).toMatchObject({ channelId: room, content: m.content })
    // Still its own copy: a later edit arrives.
    expect(await t.hub.mirror.bulk([{ ...m, content: 'Edited', edited_timestamp: new Date(Date.UTC(2026, 10, 3, 12)).toISOString() }])).toMatchObject({ updated: 1 })
  }
})
