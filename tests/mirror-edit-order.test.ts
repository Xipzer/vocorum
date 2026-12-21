// Discord only moves a message's edit time forward. A copy that carries an older edit time
// (or none) for a message the hub already has edited is a stale read, such as an import page
// fetched before the live edit arrived: it must not undo the edit.

import { once } from 'node:events'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { ChannelType, Client, GatewayIntentBits, type TextChannel } from 'discord.js'
import { startTestHub } from './helpers.ts'

let t: Awaited<ReturnType<typeof startTestHub>>
let bot: Client
let parent: TextChannel

const at = (minute: number) => new Date(Date.UTC(2026, 10, 2, 12, minute)).toISOString()
function incoming(channel_id: string, n: number) {
  const ms = Date.UTC(2026, 10, 2, 11, 0, n)
  return { channel_id, id: String((BigInt(ms) - 1420070400000n) << 22n), timestamp: new Date(ms).toISOString(),
    author: { id: '910000000000000009', username: 'fixture-writer' }, content: `Import ${n}`, edited_timestamp: null as string | null, pinned: false }
}

beforeAll(async () => {
  t = await startTestHub({ extensions: [] })
  const minted = await t.hub.store.addBot('edit-order')
  await t.hub.reload()
  bot = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent], rest: { api: `${t.hub.localUrl}/api`, retries: 0 } })
  const ready = once(bot, 'clientReady')
  await bot.login(`${minted.clientId}:${minted.secret}`)
  await ready
  parent = await bot.guilds.cache.get(t.config.guildId)!.channels.create({ name: 'edit-order', type: ChannelType.GuildText })
}, 55000)

afterAll(async () => {
  await bot?.destroy()
  await t?.cleanup()
})

const thread = async (name: string) => (await parent.threads.create({ name })).id
const stored = (id: string) => t.hub.twin.prisma.message.findUniqueOrThrow({ where: { id } })

const writers = {
  bulk: (m: ReturnType<typeof incoming>) => t.hub.mirror.bulk([m]),
  single: (m: ReturnType<typeof incoming>) => t.hub.mirror.message(null, m, { quiet: true }),
}

for (const [i, [name, write]] of Object.entries(writers).entries()) {
  const n = 50 + 20 * i
  test(`${name}: a copy without an edit time does not undo a stored edit`, async () => {
    const m = incoming(await thread(`${name} unedited`), n)
    await t.hub.mirror.bulk([{ ...m, edited_timestamp: at(5), content: 'Later text' }])
    await write(m)
    expect(await stored(m.id)).toMatchObject({ content: 'Later text', editedTimestamp: new Date(at(5)) })
  })

  test(`${name}: a copy with an older edit time does not undo a newer edit`, async () => {
    const m = incoming(await thread(`${name} older`), n + 1)
    await t.hub.mirror.bulk([{ ...m, edited_timestamp: at(5), content: 'Second edit' }])
    await write({ ...m, edited_timestamp: at(2), content: 'First edit' })
    expect(await stored(m.id)).toMatchObject({ content: 'Second edit', editedTimestamp: new Date(at(5)) })
  })

  test(`${name}: newer edits, and changes at the same edit time, still apply`, async () => {
    const m = incoming(await thread(`${name} newer`), n + 2)
    await t.hub.mirror.bulk([{ ...m, edited_timestamp: at(2), content: 'First edit' }])
    await write({ ...m, edited_timestamp: at(5), content: 'Second edit' })
    expect(await stored(m.id)).toMatchObject({ content: 'Second edit', editedTimestamp: new Date(at(5)) })
    await write({ ...m, edited_timestamp: at(5), content: 'Second edit', pinned: true })
    expect(await stored(m.id)).toMatchObject({ content: 'Second edit', pinned: true })
    const plain = incoming(m.channel_id, n + 3)
    await t.hub.mirror.bulk([plain])
    await write({ ...plain, content: 'Unfurled without an edit time' })
    expect((await stored(plain.id)).content).toBe('Unfurled without an edit time')
  })
}

test('a stale copy in an import batch leaves the rest of the batch applied', async () => {
  const id = await thread('Mixed batch')
  const kept = incoming(id, 90), other = incoming(id, 91)
  await t.hub.mirror.bulk([{ ...kept, edited_timestamp: at(5), content: 'Kept edit' }, other])
  const answer = await t.hub.mirror.bulk([kept, { ...other, edited_timestamp: at(6), content: 'Other edit' }, incoming(id, 92)])
  expect(answer).toMatchObject({ created: 1, updated: 1 })
  expect((await stored(kept.id)).content).toBe('Kept edit')
  expect((await stored(other.id)).content).toBe('Other edit')
})
