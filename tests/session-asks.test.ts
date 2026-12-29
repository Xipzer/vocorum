// A thread waits on the hub's owner only while its agent asks him something. What another agent
// sent the agent is shown in the same thread by the same bot: it marks nothing, alerts nobody, and
// a hub that starts on such a thread does not mark it either.

import { once } from 'node:events'
import { Client, GatewayIntentBits, MessageFlags, type TextChannel, type ThreadChannel } from 'discord.js'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { DaysThere } from '../src/days-there.ts'
import { Hub } from '../src/hub.ts'
import type { SessionSummary } from '../src/sessions.ts'
import { pairedDevice, startTestHub, waitFor } from './helpers.ts'

let t: Awaited<ReturnType<typeof startTestHub>>
let hub: Hub
let bot: Client<true>

beforeAll(async () => {
  t = await startTestHub()
  hub = t.hub
  const minted = await hub.store.addBot('desktop')
  await hub.reload()
  bot = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages], rest: { api: `${hub.localUrl}/api` } }) as Client<true>
  const ready = once(bot, 'clientReady')
  await bot.login(`${minted.clientId}:${minted.secret}`)
  await ready
})

afterAll(async () => {
  await bot?.destroy()
  await hub?.stop()
  await t?.cleanup()
})

const RELAYED = (owner: string) => [
  '-# » **CLI:** for your check before anything is wired.\n-# - **Question:** is the session check enough?',
  `-# » Merged 2 queued messages\n-# **CLI** 21:55: Answer each of them:\n-# **Question:** may that be the shared record?\n-# Tell <@${owner}> in your answer.`,
]

test('a question nobody answered for a week stops standing as open, also while nothing happens in its thread', async () => {
  const general = [...bot.channels.cache.values()].find((c) => 'name' in c && c.name === 'general') as TextChannel
  const thread = (await general.threads.create({ name: 'Long ago' })) as ThreadChannel
  const { id } = await thread.send({ content: 'Shall I?', components: [{ type: 1, components: [{ type: 2, style: 2, label: 'Yes', custom_id: 'yes' }] }] })
  await waitFor(() => hub.sessions.summaryOf(thread.id)?.state === 'waiting')
  await hub.twin.prisma.message.update({ where: { id }, data: { timestamp: new Date(Date.now() - 7 * 86_400_000 + 3_000) } })
  await thread.setName('Long since')
  const asked = () => hub.sessions.summaryOf(thread.id)
  await vi.waitFor(() => expect(Date.now() - Date.parse(asked()!.since)).toBeGreaterThan(6 * 86_400_000), { timeout: 5_000 })
  expect(asked()!.state).toBe('waiting')
  await vi.waitFor(() => expect(asked()!.state).toBe('idle'), { timeout: 20_000, interval: 200 })
}, 40_000)

test('a thread that is begun while he is away is new to him from its first message; one that is begun while he is there is not', async () => {
  const general = [...bot.channels.cache.values()].find((c) => 'name' in c && c.name === 'general') as TextChannel, { ownerUserId: owner } = hub.options.config
  await hub.store.markRead(owner, [[general.id, general.id]])
  const begin = async (name: string) => { const thread = await general.threads.create({ name }); await thread.send('The first of it.'); return thread.id }
  const beside = await begin('Beside him'), away = vi.spyOn(hub.daysThere, 'away').mockReturnValue(true)
  try {
    const alone = await begin('Without him')
    await vi.waitFor(async () => expect(await hub.store.readIn(owner, alone)).toBe(alone))
    expect(await hub.store.readIn(owner, beside)).toBeUndefined()
  } finally { away.mockRestore() }
  const there = new DaysThere(hub), now = Date.now()
  await there.start(now)
  await there.note(now)
  expect([0, 0.9, 1.1, 24].map((hours) => there.away(now + hours * 3_600_000))).toEqual([false, false, true, true])
})

test('a week in which he was not there does not count: what was asked meanwhile still stands as he is back, for a week of his days', async () => {
  const DAY = 86_400_000, now = Date.now(), there = new DaysThere(hub), on = async (...ago: number[]) => { for (const n of ago) await there.note(now - n * DAY) }
  await hub.store.db.execute('DELETE FROM days_there')
  // Written down since 30 days ago; there every day until nine days ago, and again today.
  await there.start(now - 30 * DAY)
  await on(...Array.from({ length: 20 }, (_, i) => 29 - i), 0)
  // A computer whose clock stood at its beginning for a while changes nothing.
  await there.note(5 * DAY)
  const fresh = new DaysThere({ store: { db: { execute: async () => ({ rows: [] }) } } } as unknown as Hub)
  await fresh.start(5 * DAY)
  await fresh.note(now)
  expect(fresh.ago(7, now)).toBe(now - 7 * DAY)
  // A day that could not be written down is written with his next move.
  let full = true, written = 0
  const disk = new DaysThere({ store: { db: { execute: async (q: unknown) => { if (typeof q === 'object') { if (full) throw new Error('full'); written++ } return { rows: [] } } } } } as unknown as Hub)
  await expect(disk.note(now)).rejects.toThrow('full')
  full = false
  await disk.note(now)
  expect(written).toBe(1)
  const before = (ago: number) => now - ago * DAY <= there.ago(7, now)
  expect([1, 9.5, 14, 17, 25].map(before)).toEqual([false, false, false, true, true])
  // Six days on, each of them his: the first day of his absence is gone.
  expect(there.ago(7, now + 6 * DAY)).toBeLessThan(now - 9 * DAY)
  for (const n of [-1, -2, -3, -4, -5, -6]) await on(n)
  expect(there.ago(7, now + 6 * DAY)).toBe(now - DAY)

  const general = [...bot.channels.cache.values()].find((c) => 'name' in c && c.name === 'general') as TextChannel
  const thread = (await general.threads.create({ name: 'Asked as he left' })) as ThreadChannel
  const { id } = await thread.send({ content: 'Shall I?', components: [{ type: 1, components: [{ type: 2, style: 2, label: 'Yes', custom_id: 'yes' }] }] })
  await waitFor(() => hub.sessions.summaryOf(thread.id)?.state === 'waiting')
  await hub.twin.prisma.message.update({ where: { id }, data: { timestamp: new Date(now - 9.5 * DAY) } })
  await hub.store.db.execute('DELETE FROM days_there')
  for (const n of [0, 10, 11, 12, 13, 14, 15, 16, 17]) await hub.store.db.execute({ sql: 'INSERT INTO days_there (day) VALUES (?)', args: [Math.floor(now / DAY) - n] })
  await hub.daysThere.start()
  await hub.sessions.recompute(thread.id)
  expect(hub.sessions.summaryOf(thread.id)?.state).toBe('waiting')
  await hub.store.db.execute('DELETE FROM days_there')
  await hub.daysThere.start()
  await hub.sessions.recompute(thread.id)
  expect(hub.sessions.summaryOf(thread.id)?.state).toBe('idle')
})

test('after a restart the threads that stand as they were are looked at last, when whoever comes back has been answered', async () => {
  const general = [...bot.channels.cache.values()].find((c) => 'name' in c && c.name === 'general') as TextChannel
  const names = ['stands', 'written in', 'at work', 'asks', 'new'], ids = new Map<string, string>()
  for (const name of names) {
    const thread = (await general.threads.create({ name })) as ThreadChannel
    await thread.send('The kiln is warm.')
    ids.set(name, thread.id)
  }
  const { sessions } = hub, { summaries } = sessions as unknown as { summaries: Map<string, SessionSummary> }
  await waitFor(() => [...ids.values()].every((id) => summaries.get(id)?.lastMessageId))
  const as = (name: string, change: Partial<SessionSummary> = {}): SessionSummary => ({ ...summaries.get(ids.get(name)!)!, state: 'done', ...change })
  const left = { ...sessions.leave(), summaries: [as('stands'), as('written in', { lastMessageId: '1' }), as('at work', { state: 'busy' }), as('asks', { state: 'waiting' })] }
  summaries.clear()
  sessions.hold(left)
  const looked = vi.spyOn(sessions, 'recompute'), seen = () => names.filter((name) => looked.mock.calls.some(([id]) => id === ids.get(name)))
  await sessions.warm(300)
  expect(seen()).toEqual(['written in', 'at work', 'asks', 'new'])
  await vi.waitFor(() => expect(seen()).toEqual(names))
  looked.mockRestore()
}, 40_000)

test('a question he can press stays open however much its agent says after it, until he presses or writes', async () => {
  const general = [...bot.channels.cache.values()].find((c) => 'name' in c && c.name === 'general') as TextChannel
  const thread = (await general.threads.create({ name: 'The boat' })) as ThreadChannel
  const press = (label: string) => [{ type: 1, components: [{ type: 2, style: 2, label, custom_id: label.toLowerCase() }] }]
  const goOn = async () => { for (let i = 0; i < 35; i++) await thread.send(`Plank ${i} is in.`) }
  const alerts = vi.spyOn(hub.notifications as unknown as { deliver(...args: unknown[]): Promise<void> }, 'deliver')
  const { sessions } = hub, now = () => sessions.summaryOf(thread.id)
  const settled = async () => { await sessions.recompute(thread.id); await sessions.questionSettled(thread.id) }
  // As a hub that has just started, which has read nothing of the thread yet.
  const anew = async () => { (sessions as unknown as { asked: Map<string, unknown> }).asked.clear(); await settled() }

  await hub.twin.simulateUserMessage({ channelId: thread.id, userId: t.config.ownerUserId, content: 'Build it.' })
  await thread.send('Which wood for the hull, **Larch** or oak?')
  const wood = await thread.send({ components: press('Larch') })
  await goOn()
  await settled()
  const larch = { state: 'waiting', ask: { messageId: wood.id, before: 'Which wood for the hull, Larch or oak?', choices: [{ label: 'Larch' }] } }
  expect(now()).toMatchObject(larch)
  expect(await sessions.question(thread.id, wood.id)).toContain('Which wood')
  await anew()
  expect(now()).toMatchObject(larch)

  const paint = await thread.send({ content: 'And which paint?', components: press('Blue') })
  await goOn()
  await settled()
  expect(now()).toMatchObject({ state: 'waiting', ask: { messageId: paint.id, text: 'And which paint?' } })
  expect(await sessions.question(thread.id, wood.id), 'the one before it is open beside it').toContain('Which wood')
  await paint.edit({ content: '-# clicked "Blue"', components: [] })
  await settled()
  expect(now(), 'his press leaves the other one').toMatchObject(larch)
  expect(await sessions.question(thread.id, paint.id)).toBeNull()
  await hub.notifications.flush()
  expect(alerts.mock.calls.filter((call) => (call[2] as { kind: string }).kind === 'needs_you')).toHaveLength(2)

  await hub.twin.simulateUserMessage({ channelId: thread.id, userId: t.config.ownerUserId, content: 'Oak, and go on.' })
  for (const look of [settled, goOn, settled, anew]) {
    await look()
    expect(now()?.state).not.toBe('waiting')
  }
  expect(await sessions.question(thread.id, wood.id)).toBeNull()
  alerts.mockRestore()
}, 60_000)

test('a question further up ends with his message that waited, also where that is delivered only long after; what no turn holds hides none', async () => {
  const general = [...bot.channels.cache.values()].find((c) => 'name' in c && c.name === 'general') as TextChannel
  const thread = (await general.threads.create({ name: 'The mast' })) as ThreadChannel
  const press = (label: string) => [{ type: 1, components: [{ type: 2, style: 2, label, custom_id: label.toLowerCase() }] }]
  const goOn = async () => { for (let i = 0; i < 35; i++) await thread.send(`Rope ${i} is up.`) }
  const { sessions } = hub, now = () => sessions.summaryOf(thread.id)
  const settled = async () => { await sessions.recompute(thread.id); await sessions.questionSettled(thread.id) }
  const his = (content: string, extra?: Record<string, unknown>) => hub.twin.simulateUserMessage({ channelId: thread.id, userId: t.config.ownerUserId, content, ...(extra && { extra }) })

  await his('Raise it.')
  const mast = await thread.send({ content: 'One mast or two?', components: press('Two') })
  await goOn()
  // An answer to a command is no part of the turn.
  const menu = await thread.send({ content: 'Pick a model', components: press('Small') })
  await hub.twin.prisma.message.update({ where: { id: menu.id }, data: { type: 20 } })
  const { id } = await his('Two, please.', { delivery: 'queue' })
  await goOn()
  await settled()
  expect(now()).toMatchObject({ state: 'waiting', ask: { messageId: mast.id } })

  await hub.twin.prisma.message.update({ where: { id }, data: { extra: JSON.stringify({ delivery: 'queue', delivery_outcome: 'delivered' }) } })
  await settled()
  expect(now()?.state).not.toBe('waiting')
  expect(await sessions.question(thread.id, mast.id)).toBeNull()
}, 60_000)

test.each([
  ['Which one stays, <@me>?', 'Which one stays?'],
  ['Which one stays <@me>', 'Which one stays'],
  ['So, <@me>, which one stays?', 'So, which one stays?'],
  ['<@me>, which one stays?', 'which one stays?'],
])('his name in a question takes its comma along: %s', async (said, reads) => {
  const channel = (await bot.channels.fetch((await hub.twin.prisma.channel.findFirstOrThrow({ where: { name: 'general', type: 0 } })).id)) as TextChannel
  const thread = await channel.threads.create({ name: 'Two lamps' })
  await hub.twin.simulateUserMessage({ channelId: thread.id, userId: t.config.ownerUserId, content: 'Pick the lamp.' })
  await thread.send(said.replace('<@me>', `<@${t.config.ownerUserId}>`))
  await hub.sessions.recompute(thread.id)
  expect(hub.sessions.summaryOf(thread.id)?.ask?.text).toBe(reads)
})

test('relayed prompts mark no thread and alert nobody, before and after a restart of the hub; a real question does', async () => {
  const owner = t.config.ownerUserId
  const phone = await pairedDevice(hub, 'phone')
  const state = await phone.json('/client/state')
  const general = (await bot.channels.fetch(state.channels.find((c: { name: string }) => c.name === 'general').id)) as TextChannel
  const alerts = vi.spyOn(hub.notifications as unknown as { deliver(...args: unknown[]): Promise<void> }, 'deliver')
  const told = (kind: string) => alerts.mock.calls.filter((call) => (call[2] as { kind: string }).kind === kind).length
  const relayed = (await general.threads.create({ name: 'Second reader' })) as ThreadChannel
  const asked = (await general.threads.create({ name: 'Pick a colour' })) as ThreadChannel
  for (const content of RELAYED(owner)) await relayed.send({ content, flags: MessageFlags.SuppressNotifications })
  await relayed.send('Yes, the session check is enough.')
  const question = await asked.send({ content: 'Blue or green?', components: [{ type: 1, components: [{ type: 2, style: 2, label: 'Blue', custom_id: 'blue' }, { type: 2, style: 2, label: 'Green', custom_id: 'green' }] }] })
  await waitFor(() => hub.sessions.summaryOf(asked.id)?.state === 'waiting' && hub.sessions.summaryOf(relayed.id)?.lastMessageId)
  await hub.notifications.flush()
  expect(hub.sessions.summaryOf(relayed.id)?.state).toBe('idle')
  expect(told('needs_you')).toBe(1)
  expect(told('mention')).toBe(0)

  await bot.destroy()
  await hub.stop()
  hub = new Hub({ paths: t.paths, config: t.config, port: 0 })
  await hub.start()
  await waitFor(() => hub.sessions.summaryOf(asked.id))
  expect(hub.sessions.summaryOf(asked.id)).toMatchObject({ state: 'waiting', ask: { messageId: question.id } })
  await waitFor(() => hub.sessions.summaryOf(relayed.id))
  expect(hub.sessions.summaryOf(relayed.id)?.state).toBe('idle')
})
