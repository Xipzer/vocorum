// Discord only moves a message's edit time forward. A copy that carries an older edit time
// (or none) for a message the hub already has edited is a stale read, such as an import page
// fetched before the live edit arrived: it must not undo the edit.

import { once } from 'node:events'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { ChannelType, Client, GatewayIntentBits, type TextChannel } from 'discord.js'
import { pairedDevice, startTestHub } from './helpers.ts'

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

  test(`${name}: a stale copy still brings its pin and link preview, not its words`, async () => {
    const embeds = [{ type: 'link', url: 'https://example.com', title: 'Example' }]
    for (const [k, edited] of [[0, null], [1, at(2)]] as const) {
      const m = incoming(await thread(`${name} stale pin ${k}`), n + 5 + k)
      await t.hub.mirror.bulk([{ ...m, edited_timestamp: at(5), content: 'Later text' }])
      await write({ ...m, edited_timestamp: edited, pinned: true, embeds } as never)
      const row = await stored(m.id)
      expect(row).toMatchObject({ content: 'Later text', editedTimestamp: new Date(at(5)), pinned: true })
      expect(JSON.parse(row.embeds)).toHaveLength(1)
    }
  })

  test(`${name}: a stale copy of an edited voice message keeps its transcript and takes its pin`, async () => {
    const m = { ...incoming(await thread(`${name} voice`), n + 4), flags: 8192 }
    await t.hub.mirror.message(null, { ...m, edited_timestamp: at(5), content: 'Corrected transcript' }, { quiet: true })
    await write({ ...m, edited_timestamp: at(2), content: 'Earlier transcript', pinned: true })
    expect(await stored(m.id)).toMatchObject({ content: 'Corrected transcript', editedTimestamp: new Date(at(5)), pinned: true, flags: 8192 })
  })

  test(`${name}: a link preview alone reaches a message nobody edited`, async () => {
    const m = incoming(await thread(`${name} unfurl`), n + 7)
    await t.hub.mirror.bulk([m])
    await write({ ...m, embeds: [{ type: 'link', url: 'https://example.com', title: 'Example' }] } as never)
    expect(JSON.parse((await stored(m.id)).embeds)).toHaveLength(1)
  })

  test(`${name}: a stale copy keeps the stored mentions and components`, async () => {
    const row = (label: string) => [{ type: 1, components: [{ type: 2, style: 5, label, url: 'https://example.com' }] }]
    const m = incoming(await thread(`${name} stale parts`), n + 8)
    await t.hub.mirror.bulk([{ ...m, edited_timestamp: at(5), content: 'Later text', components: row('Later'), mentions: [], mention_everyone: false } as never])
    await write({ ...m, edited_timestamp: at(2), content: 'Earlier <@910000000000000031> @everyone', components: row('Earlier'),
      mentions: [{ id: '910000000000000031', username: 'named-earlier' }], mention_everyone: true, pinned: true } as never)
    const stored_ = await stored(m.id)
    expect(stored_).toMatchObject({ content: 'Later text', mentionEveryone: false, pinned: true })
    expect(JSON.parse(stored_.mentions)).toEqual([])
    expect(JSON.parse(stored_.components)[0].components[0].label).toBe('Later')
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

// Reviewer Part 22h: an edit made in the hub stores the hub's edit time, which Discord's copy never
// carries. A later pin or link preview from Discord still reaches the message, and the edit stays.
test('a Discord pin and preview reach a message the owner edited in the hub', async () => {
  const OWNER_DISCORD = '910000000000000077'
  t.hub.options.config.ownerDiscordIds = [OWNER_DISCORD]
  const owner = await pairedDevice(t.hub, 'owner-laptop')
  const channel = await thread('owner edit')
  const m = { ...incoming(channel, 120), author: { id: OWNER_DISCORD, username: 'owner-on-discord' }, content: 'Typed on Discord' }
  await t.hub.mirror.message(null, m, { quiet: true })
  expect((await stored(m.id)).authorId).toBe(t.hub.options.config.ownerUserId)
  expect((await owner.fetch(`/client/channels/${channel}/messages/${m.id}`, { method: 'PATCH', json: { content: 'Edited in the hub' } })).status).toBe(200)
  const edited = (await stored(m.id)).editedTimestamp
  expect(edited).not.toBeNull()
  await t.hub.mirror.message(null, { ...m, pinned: true }, { quiet: true })
  expect(await stored(m.id)).toMatchObject({ content: 'Edited in the hub', editedTimestamp: edited, pinned: true })
  await t.hub.mirror.bulk([{ ...m, pinned: true, embeds: [{ type: 'link', url: 'https://example.com', title: 'Example' }] } as never])
  const row = await stored(m.id)
  expect(row).toMatchObject({ content: 'Edited in the hub', editedTimestamp: edited, pinned: true })
  expect(JSON.parse(row.embeds)).toHaveLength(1)
})
