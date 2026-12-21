// A thread's count is its chat messages: a removal by a bot, by an interaction or by the mirror
// takes one off in the same transaction as the row, as a local removal already does, and a board
// carrier (a hidden Workspace message) is never counted, on every surface that names a count.
// Imports: a fresh row and its count commit together, also for one mirrored message.

import { once } from 'node:events'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { ButtonStyle, ChannelType, Client, ComponentType, GatewayIntentBits, type ForumChannel, type TextChannel, type ThreadChannel } from 'discord.js'
import { BOARD_FILE } from '../src/workspace-board.ts'
import { pairedDevice, startTestHub, waitFor, type TestDevice } from './helpers.ts'

let t: Awaited<ReturnType<typeof startTestHub>>
let bot: Client
let parent: TextChannel
let owner: TestDevice

const board = (v: number) => ({ name: BOARD_FILE, attachment: Buffer.from(`---\npanel: board\ntitle: Status\nv: ${v}\n---\nLocal evidence ${v}`) })
function incoming(channel_id: string, n: number) {
  const ms = Date.UTC(2026, 10, 2, 11, 0, n)
  return { channel_id, id: String((BigInt(ms) - 1420070400000n) << 22n), timestamp: new Date(ms).toISOString(),
    author: { id: '910000000000000009', username: 'fixture-writer' }, content: `Import ${n}` }
}

beforeAll(async () => {
  t = await startTestHub({ extensions: [] })
  const minted = await t.hub.store.addBot('thread-population')
  await t.hub.reload()
  owner = await pairedDevice(t.hub)
  bot = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent], rest: { api: `${t.hub.localUrl}/api`, retries: 0 } })
  const ready = once(bot, 'clientReady')
  await bot.login(`${minted.clientId}:${minted.secret}`)
  await ready
  parent = await bot.guilds.cache.get(t.config.guildId)!.channels.create({ name: 'thread-population', type: ChannelType.GuildText })
}, 55000)

afterAll(async () => {
  await bot?.destroy()
  await t?.cleanup()
})

const rows = (id: string) => t.hub.twin.prisma.message.count({ where: { channelId: id } })
const stored = async (id: string) => (await t.hub.twin.prisma.channel.findUniqueOrThrow({ where: { id } })).messageCount
// Every count a device can read for a thread.
async function shown(id: string) {
  const state = await owner.json('/client/state')
  const card = await owner.json(`/client/channels/${id}/messages?thread_card=1`)
  const one = await owner.json(`/client/channels/${id}`)
  return [(state.threads as any[]).find((c) => c.id === id)?.message_count, card.thread_card?.message_count, one.message_count]
}

test('a bot removing a reply takes it off the count', async () => {
  const th = await parent.threads.create({ name: 'Bot removal' })
  await th.send('One')
  const two = await th.send('Two')
  await two.delete()
  expect(await rows(th.id)).toBe(1)
  expect(await stored(th.id)).toBe(1)
  expect(await shown(th.id)).toEqual([1, 1, 1])
})

test('an interaction removing its message takes it off the count', async () => {
  const th = await parent.threads.create({ name: 'Interaction removal' })
  await th.send('One')
  const asked = await th.send({ content: 'Choose', components: [{ type: ComponentType.ActionRow, components: [{ type: ComponentType.Button, style: ButtonStyle.Primary, custom_id: 'remove', label: 'Remove' }] }] })
  let status = 0
  const onClick = async (i: import('discord.js').Interaction) => {
    if (!i.isButton() || i.channelId !== th.id) return
    await i.deferUpdate()
    status = (await fetch(`${t.hub.localUrl}/api/v10/webhooks/${i.applicationId}/${i.token}/messages/@original`, { method: 'DELETE' })).status
  }
  bot.on('interactionCreate', onClick)
  try {
    await owner.fetch('/client/interactions', { method: 'POST', json: { type: 'button', channelId: th.id, messageId: asked.id, customId: 'remove' } })
    await waitFor(() => status)
  } finally { bot.off('interactionCreate', onClick) }
  expect(status).toBe(204)
  expect(await rows(th.id)).toBe(1)
  expect(await stored(th.id)).toBe(1)
})

test('the mirror removing a copied message takes it off the count', async () => {
  const th = await parent.threads.create({ name: 'Mirror removal' })
  const copies = [incoming(th.id, 10), incoming(th.id, 11)]
  await t.hub.mirror.bulk(copies)
  await t.hub.mirror.deleteMessage(null, copies[0]!.id)
  await t.hub.mirror.deleteMessage(null, copies[0]!.id)
  expect(await rows(th.id)).toBe(1)
  expect(await stored(th.id)).toBe(1)
})

async function settled(th: ThreadChannel) {
  await t.hub.boards.settled(th.id)
  await t.hub.events.flush()
}

test('a board carrier is not counted, whether sent as one, edited into one, or removed', async () => {
  const sent = await parent.threads.create({ name: 'Sent board' })
  await sent.send('Visible')
  const carrier = await sent.send({ content: 'Board', files: [board(1)] })
  await settled(sent)
  expect(await shown(sent.id)).toEqual([1, 1, 1])
  await carrier.delete()
  await settled(sent)
  expect(await shown(sent.id)).toEqual([1, 1, 1])

  const edited = await parent.threads.create({ name: 'Edited board' })
  await edited.send('Ordinary')
  const second = await edited.send('Second')
  await second.edit({ content: 'Board edit', attachments: [], files: [board(1)] })
  await settled(edited)
  expect(await shown(edited.id)).toEqual([1, 1, 1])
})

test('a thread update names the count without its carrier', async () => {
  const th = await parent.threads.create({ name: 'Renamed board' })
  await th.send('Visible')
  await th.send({ content: 'Board', files: [board(1)] })
  await settled(th)
  const renamed = await owner.json(`/client/channels/${th.id}`, { method: 'PATCH', json: { name: 'Renamed board, again' } })
  // A rename adds its own system line, which is a chat message; the carrier is not.
  expect(renamed.message_count).toBe(await rows(th.id) - 1)
  expect(await shown(th.id)).toEqual([renamed.message_count, renamed.message_count, renamed.message_count])
})

test('one mirrored message and its count commit together', async () => {
  const th = await parent.threads.create({ name: 'Mirrored one' })
  const prisma = t.hub.twin.prisma
  const start = prisma.$transaction.bind(prisma) as any
  const fail = vi.spyOn(prisma, '$transaction').mockImplementationOnce((async (fn: any, opts: any) => start(async (tx: any) => {
    await fn(tx)
    throw Error('injected before commit')
  }, opts)) as any)
  try { await expect(t.hub.mirror.message(null, incoming(th.id, 20), { quiet: true })).rejects.toThrow('injected before commit') } finally { fail.mockRestore() }
  expect([await rows(th.id), await stored(th.id)]).toEqual([0, 0])
  await t.hub.mirror.message(null, incoming(th.id, 20), { quiet: true })
  await t.hub.mirror.message(null, incoming(th.id, 20), { quiet: true })
  expect([await rows(th.id), await stored(th.id)]).toEqual([1, 1])
})

// The next count write fails, on whichever client makes it: a stop between a message and its count.
function failNextCountWrite() {
  const prisma = t.hub.twin.prisma as any
  const fault = Error('injected at the count write')
  const direct = vi.spyOn(prisma.channel, 'update').mockRejectedValueOnce(fault)
  const start = prisma.$transaction.bind(prisma)
  const failing = (tx: any) => new Proxy(tx, { get: (o, k) => k === 'channel' ? new Proxy(o.channel, { get: (c, m) => m === 'update' ? () => Promise.reject(fault) : c[m] }) : o[k] })
  const wrapped = vi.spyOn(prisma, '$transaction').mockImplementationOnce((async (fn: any, opts: any) => typeof fn === 'function' ? start((tx: any) => fn(failing(tx)), opts) : start(fn, opts)) as any)
  return () => { direct.mockRestore(); wrapped.mockRestore() }
}
const exact = async (id: string) => expect(await stored(id)).toBe(await rows(id))

test('a pin line and its count commit together', async () => {
  const th = await parent.threads.create({ name: 'Pin line' })
  const one = await th.send('Pin me')
  const restore = failNextCountWrite()
  try { await expect(one.pin()).rejects.toThrow() } finally { restore() }
  await exact(th.id)
  const two = await th.send('Pin me too')
  await two.pin()
  await exact(th.id)
  expect(await rows(th.id)).toBe(3)
})

test("an interaction's message and its count commit together", async () => {
  const th = await parent.threads.create({ name: 'Follow-up' })
  const asked = await th.send({ content: 'Choose', components: [{ type: ComponentType.ActionRow, components: [{ type: ComponentType.Button, style: ButtonStyle.Primary, custom_id: 'more', label: 'More' }] }] })
  const statuses: number[] = []
  const onClick = async (i: import('discord.js').Interaction) => {
    if (!i.isButton() || i.channelId !== th.id) return
    await i.deferUpdate()
    const followUp = () => fetch(`${t.hub.localUrl}/api/v10/webhooks/${i.applicationId}/${i.token}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ content: 'Follow-up' }) })
    const restore = failNextCountWrite()
    try { statuses.push((await followUp()).status) } finally { restore() }
    statuses.push((await followUp()).status)
  }
  bot.on('interactionCreate', onClick)
  try {
    await owner.fetch('/client/interactions', { method: 'POST', json: { type: 'button', channelId: th.id, messageId: asked.id, customId: 'more' } })
    await waitFor(() => statuses.length === 2)
  } finally { bot.off('interactionCreate', onClick) }
  expect(statuses[0]).toBeGreaterThanOrEqual(500)
  expect(statuses[1]).toBe(200)
  await exact(th.id)
  expect(await rows(th.id)).toBe(2)
})

test("a forum post's opening message and its count commit together", async () => {
  const forum = await bot.guilds.cache.get(t.config.guildId)!.channels.create({ name: 'population-forum', type: ChannelType.GuildForum }) as ForumChannel
  const restore = failNextCountWrite()
  try { await expect(forum.threads.create({ name: 'Opening', message: { content: 'Hello' } })).rejects.toThrow() } finally { restore() }
  const posts = await forum.threads.create({ name: 'Second opening', message: { content: 'Hello again' } })
  for (const c of await t.hub.twin.prisma.channel.findMany({ where: { parentId: forum.id } })) await exact(c.id)
  expect(await rows(posts.id)).toBe(1)
})
