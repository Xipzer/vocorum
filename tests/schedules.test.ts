// Scheduled messages (once or on a UTC cron) and reminders, per person.

import os from 'node:os'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { Client, GatewayIntentBits, type Message, type TextChannel } from 'discord.js'
import { nextCron, parseCron } from '../src/schedules.ts'
import { TestDevice, pairedDevice, startTestHub, waitFor } from './helpers.ts'

let t: Awaited<ReturnType<typeof startTestHub>>
let bot: Client
let owner: TestDevice
let general: TextChannel
const seen: Message[] = []

beforeAll(async () => {
  t = await startTestHub()
  const minted = await t.hub.store.addBot('desk-pc')
  await t.hub.reload()
  bot = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent], rest: { api: `${t.hub.localUrl}/api`, version: '10' } })
  bot.on('messageCreate', (m) => void seen.push(m))
  const ready = new Promise<void>((resolve) => bot.once('clientReady', () => resolve()))
  await bot.login(`${minted.clientId}:${minted.secret}`)
  await ready
  owner = await pairedDevice(t.hub, 'owner-laptop')
  const state = await owner.json('/client/state')
  general = (await bot.channels.fetch(state.channels.find((c: { name: string }) => c.name === 'general').id)) as TextChannel
})

afterAll(async () => {
  await bot.destroy()
  await t.cleanup()
})

test('cron: five UTC fields, steps, ranges and lists', () => {
  const monday = Date.UTC(2026, 10, 23, 8, 30) // Monday 23 Nov 2026, 08:30 UTC
  expect(nextCron('0 9 * * 1', monday)).toBe(Date.UTC(2026, 10, 23, 9, 0))
  expect(nextCron('0 9 * * 1', Date.UTC(2026, 10, 23, 9, 0))).toBe(Date.UTC(2026, 10, 30, 9, 0))
  expect(nextCron('*/15 * * * *', Date.UTC(2026, 10, 23, 8, 31))).toBe(Date.UTC(2026, 10, 23, 8, 45))
  expect(nextCron('0 9,18 * * *', Date.UTC(2026, 10, 23, 10, 0))).toBe(Date.UTC(2026, 10, 23, 18, 0))
  expect(nextCron('30 6 1 * *', monday)).toBe(Date.UTC(2026, 11, 1, 6, 30))
  expect(nextCron('0 0 * * 7', monday)).toBe(Date.UTC(2026, 10, 29, 0, 0))
  for (const bad of ['', '* * * *', '60 * * * *', '* 24 * * *', '* * 0 * *', 'a b c d e', '*/0 * * * *']) expect(parseCron(bad)).toBeNull()
})

test('cron in a time zone keeps its local hour when the clocks change', () => {
  const london = 'Europe/London'
  // 2026: clocks go back on 25 October and forward on 29 March, both at 01:00 UTC.
  expect(nextCron('0 9 * * *', Date.UTC(2026, 9, 23, 12, 0), london)).toBe(Date.UTC(2026, 9, 24, 8, 0))
  expect(nextCron('0 9 * * *', Date.UTC(2026, 9, 24, 12, 0), london)).toBe(Date.UTC(2026, 9, 25, 9, 0))
  // The hour that comes twice fires once; the hour that never comes fires once, an hour on.
  const twice = nextCron('30 1 * * *', Date.UTC(2026, 9, 24, 12, 0), london)!
  expect(twice).toBe(Date.UTC(2026, 9, 25, 0, 30))
  expect(nextCron('30 1 * * *', twice, london)).toBe(Date.UTC(2026, 9, 26, 1, 30))
  const never = nextCron('30 1 * * *', Date.UTC(2026, 2, 28, 12, 0), london)!
  expect(never).toBe(Date.UTC(2026, 2, 29, 1, 30))
  expect(nextCron('30 1 * * *', never, london)).toBe(Date.UTC(2026, 2, 30, 0, 30))
  // Started inside the second pass of the repeated hour, a frequent repeat waits for the hour to end.
  const second = Date.parse('2026-10-25T01:20:30Z')
  expect(nextCron('*/5 * * * *', second, london)).toBe(Date.parse('2026-10-25T02:00:00Z'))
  expect(nextCron('* * * * *', second, london)).toBe(Date.parse('2026-10-25T02:00:00Z'))
  expect(nextCron('* * * * *', Date.parse('2026-10-25T00:20:30Z'), london)).toBe(Date.parse('2026-10-25T00:21:00Z'))
  // Across the hour that never comes, a frequent repeat runs on the hour and carries on after it.
  expect(nextCron('*/5 * * * *', Date.parse('2026-03-29T00:58:00Z'), london)).toBe(Date.parse('2026-03-29T01:00:00Z'))
  expect(nextCron('*/5 * * * *', Date.parse('2026-03-29T01:00:00Z'), london)).toBe(Date.parse('2026-03-29T01:05:00Z'))
  // Days are the zone's days: Monday midnight in Tokyo is Sunday afternoon in UTC.
  expect(nextCron('0 0 * * 1', Date.UTC(2026, 10, 23, 0, 0), 'Asia/Tokyo')).toBe(Date.UTC(2026, 10, 29, 15, 0))
})

test('a recurring message is kept in the time zone it was made in; an unknown zone is refused', async () => {
  const s = await owner.json('/client/schedules', { method: 'POST', json: { kind: 'message', channel_id: general.id, content: 'morning note', cron: '0 9 * * *', zone: 'Asia/Tokyo' } })
  expect(s.zone).toBe('Asia/Tokyo')
  expect(new Date(s.next_at).getUTCHours()).toBe(0)
  await owner.json(`/client/schedules/${s.id}`, { method: 'DELETE' })
  expect((await owner.fetch('/client/schedules', { method: 'POST', json: { kind: 'message', channel_id: general.id, content: 'x', cron: '0 9 * * *', zone: 'Mars/Olympus' } })).status).toBe(400)
})

test('a scheduled message is posted as its author at the time, and the agent receives it', async () => {
  const at = Date.now() + 3_600_000
  expect((await owner.fetch('/client/schedules', { method: 'POST', json: { kind: 'message', channel_id: general.id, content: 'x', at: Date.now() - 3_600_000 } })).status).toBe(400)
  const s = await owner.json('/client/schedules', { method: 'POST', json: { kind: 'message', channel_id: general.id, content: 'run the nightly report', at } })
  expect(s).toMatchObject({ kind: 'message', status: 'pending', next_at: at })
  await t.hub.schedules.runDue(at - 1000)
  expect(seen.some((m) => m.content === 'run the nightly report')).toBe(false)
  await t.hub.schedules.runDue(at)
  const got = await waitFor(() => seen.find((m) => m.content === 'run the nightly report'))
  expect(got.author.id).toBe(t.config.ownerUserId)
  const [after] = (await owner.json('/client/schedules')).schedules.filter((x: { id: string }) => x.id === s.id)
  expect(after).toMatchObject({ status: 'done', next_at: null })
  expect(after.last_result).toMatch(/^posted \d+$/)
  // A silent message stays silent when it is posted later, and carries no other flag.
  await owner.json('/client/schedules', { method: 'POST', json: { kind: 'message', channel_id: general.id, content: 'quiet report', flags: 4096 | 64, at } })
  await t.hub.schedules.runDue(at)
  await waitFor(() => seen.find((m) => m.content === 'quiet report'))
  const posted = (await owner.json(`/client/channels/${general.id}/messages`)).messages.find((m: { content: string }) => m.content === 'quiet report')
  expect(posted.flags).toBe(4096)
})

test('a scheduled reply is posted as one, with its mention as he set it; the message gone, his words go without', async () => {
  const at = Date.now() + 3_600_000
  const plan = async (content: string, more: object) => owner.json('/client/schedules', { method: 'POST', json: { kind: 'message', channel_id: general.id, content, at, ...more } })
  const asked = await general.send('Which of the two?'), gone = await general.send('And which colour?')
  expect(await plan('the first', { message_id: asked.id })).toMatchObject({ message_id: asked.id })
  expect(await plan('the first, quietly', { message_id: asked.id, ping: false })).toMatchObject({ message_id: asked.id, ping: false })
  expect(await plan('red', { message_id: gone.id })).not.toHaveProperty('ping')
  await gone.delete()
  await t.hub.schedules.runDue(at)
  const posted = async (words: string) => (await owner.json(`/client/channels/${general.id}/messages`)).messages.find((m: { content: string }) => m.content === words)
  expect(await posted('the first')).toMatchObject({ type: 19, message_reference: { message_id: asked.id }, mentions: [{ id: bot.user!.id }] })
  expect(await posted('the first, quietly')).toMatchObject({ type: 19, message_reference: { message_id: asked.id }, mentions: [] })
  const red = await posted('red')
  expect(red).toMatchObject({ type: 0 })
  expect(red.message_reference ?? null).toBeNull()
})

test('a recurring message keeps its next time after each run; cancelling stops it', async () => {
  const s = await owner.json('/client/schedules', { method: 'POST', json: { kind: 'message', channel_id: general.id, content: 'weekly check', cron: '0 9 * * 1' } })
  const first = s.next_at as number
  expect(new Date(first).getUTCDay()).toBe(1)
  await t.hub.schedules.runDue(first)
  await waitFor(() => seen.find((m) => m.content === 'weekly check'))
  const [again] = (await owner.json('/client/schedules')).schedules.filter((x: { id: string }) => x.id === s.id)
  expect(again).toMatchObject({ status: 'pending', next_at: first + 7 * 86_400_000 })
  expect(await owner.json(`/client/schedules/${s.id}`, { method: 'DELETE' })).toEqual({ cancelled: s.id })
  expect((await owner.json('/client/schedules')).schedules.some((x: { id: string }) => x.id === s.id)).toBe(false)
})

test('a reminder notifies its owner about a message', async () => {
  const target = await general.send('deploy window opens at 14:00')
  const pushed: Array<{ kind: string; title: string; body: string; message_id: string | null }> = []
  const original = t.hub.notifications.pushAll.bind(t.hub.notifications)
  t.hub.notifications.pushAll = async (payload, only) => {
    pushed.push({ kind: payload.kind, title: payload.title, body: payload.body, message_id: payload.message_id })
    return original(payload, only)
  }
  const at = Date.now() + 7_200_000
  expect((await owner.fetch('/client/schedules', { method: 'POST', json: { kind: 'reminder', channel_id: general.id, message_id: '123', at } })).status).toBe(404)
  await owner.json('/client/schedules', { method: 'POST', json: { kind: 'reminder', channel_id: general.id, message_id: target.id, at } })
  await t.hub.schedules.runDue(at)
  expect(pushed).toEqual([{ kind: 'reminder', title: 'Reminder', body: 'deploy window opens at 14:00', message_id: target.id }])
  t.hub.notifications.pushAll = original
})

test('schedules are private to their owner and need access to the channel', async () => {
  const invite = await owner.json(`/client/guilds/${t.config.guildId}/invites`, { method: 'POST', json: { username: 'sam' } })
  await t.hub.store.setProfile(invite.user.id, { tailscaleLogin: 'sam@example.com' })
  await t.hub.reload()
  const sam = new TestDevice(t.hub, { 'tailscale-user-login': 'sam@example.com' })
  await sam.pair(invite.code)
  const mine = await owner.json('/client/schedules', { method: 'POST', json: { kind: 'reminder', channel_id: general.id, content: 'private note', at: Date.now() + 60_000 } })
  expect((await sam.json('/client/schedules')).schedules).toEqual([])
  expect((await sam.fetch(`/client/schedules/${mine.id}`, { method: 'DELETE' })).status).toBe(404)
  expect((await sam.fetch('/client/schedules', { method: 'POST', json: { kind: 'message', channel_id: '999999999999999999', content: 'x', at: Date.now() + 60_000 } })).status).toBe(404)
})

test('reminders: listed until done, due after they fire, snoozed with a new time', async () => {
  const target = await general.send('rotate the keys this week')
  const at = Date.now() + 5_400_000
  const created = await owner.json('/client/reminders', { method: 'POST', json: { channel_id: general.id, message_id: target.id, at, note: 'keys' } })
  expect(created).toMatchObject({ channel_id: general.id, message_id: target.id, at, note: 'keys', due: false })
  const list = async () => (await owner.json('/client/reminders')).reminders.find((r: { id: string }) => r.id === created.id)
  await t.hub.schedules.runDue(at)
  expect(await list()).toMatchObject({ due: true })
  const later = Date.now() + 9_000_000
  expect(await owner.json(`/client/reminders/${created.id}`, { method: 'PATCH', json: { at: later } })).toMatchObject({ at: later, due: false })
  expect(await list()).toMatchObject({ at: later, due: false })
  expect(await owner.json(`/client/reminders/${created.id}`, { method: 'DELETE' })).toEqual({ deleted: created.id })
  expect(await list()).toBeUndefined()
  expect((await owner.fetch(`/client/reminders/${created.id}`, { method: 'DELETE' })).status).toBe(404)
})

test('schedule rows: a fired reminder is snoozed or dismissed on its one row, with the message excerpt', async () => {
  const target = await general.send('renew the certificate before Friday')
  const at = Date.now() + 3_000_000
  const s = await owner.json('/client/schedules', { method: 'POST', json: { kind: 'reminder', channel_id: general.id, message_id: target.id, at } })
  const row = async () => (await owner.json('/client/schedules')).schedules.find((x: { id: string }) => x.id === s.id)
  expect((await row()).message).toMatchObject({ content: 'renew the certificate before Friday', author: { id: bot.user!.id, username: bot.user!.username } })
  await t.hub.schedules.runDue(at)
  expect(await row()).toMatchObject({ status: 'done' })
  const later = Date.now() + 6_000_000
  expect(await owner.json(`/client/schedules/${s.id}`, { method: 'PATCH', json: { at: later } })).toMatchObject({ id: s.id, status: 'pending', next_at: later })
  await t.hub.schedules.runDue(later)
  expect(await row()).toMatchObject({ status: 'done' })
  expect(await owner.json(`/client/schedules/${s.id}`, { method: 'DELETE' })).toEqual({ cancelled: s.id })
  expect(await row()).toBeUndefined()
  // A recurring schedule is not moved this way.
  const weekly = await owner.json('/client/schedules', { method: 'POST', json: { kind: 'message', channel_id: general.id, content: 'standup', cron: '0 9 * * 1' } })
  expect((await owner.fetch(`/client/schedules/${weekly.id}`, { method: 'PATCH', json: { at: later } })).status).toBe(404)
})

// Last: it runs everything still pending at a time far ahead.
test('a repeat that runs late inside a repeated hour stays pending for the next time after it', async () => {
  const s = await owner.json('/client/schedules', { method: 'POST', json: { kind: 'message', channel_id: general.id, content: 'five-minute beat', cron: '*/5 * * * *', zone: 'Europe/London' } })
  // 31 October 2027, 01:20 for the second time in London: as after a restart in that hour.
  await t.hub.schedules.runDue(Date.parse('2027-10-31T01:20:30Z'))
  const [after] = (await owner.json('/client/schedules')).schedules.filter((x: { id: string }) => x.id === s.id)
  expect(after).toMatchObject({ status: 'pending', next_at: Date.parse('2027-10-31T02:00:00Z') })
  await owner.json(`/client/schedules/${s.id}`, { method: 'DELETE' })
})

test('the hub stops after a scheduled message was posted and before its schedule moved on: that time is posted once, and the next time once', async () => {
  const s = await owner.json('/client/schedules', { method: 'POST', json: { kind: 'message', channel_id: general.id, content: 'hourly beat', cron: '0 * * * *' } })
  const first = s.next_at as number
  const posted = () => t.hub.twin.prisma.message.count({ where: { channelId: general.id, content: 'hourly beat' } })
  // The stop: the message is in, the schedule still says this time is due.
  const batch = t.hub.store.db.batch.bind(t.hub.store.db)
  const stop = vi.spyOn(t.hub.store.db, 'batch').mockImplementation((async (...args: Parameters<typeof batch>) => {
    const [statement] = args[0]
    if (typeof statement === 'object' && statement.sql.startsWith('UPDATE schedules SET status')) {
      stop.mockRestore()
      throw new Error('the hub stops here')
    }
    return batch(...args)
  }) as typeof batch)
  await expect(t.hub.schedules.runDue(first)).rejects.toThrow('the hub stops here')
  expect(await posted()).toBe(1)
  // Back: the same due time is run again, and once more for good measure.
  await t.hub.schedules.runDue(first)
  await t.hub.schedules.runDue(first)
  expect(await posted()).toBe(1)
  const [after] = (await owner.json('/client/schedules')).schedules.filter((x: { id: string }) => x.id === s.id)
  expect(after).toMatchObject({ status: 'pending', next_at: first + 3_600_000 })
  // The next time is its own message.
  await t.hub.schedules.runDue(first + 3_600_000)
  expect(await posted()).toBe(2)
  await expect.poll(() => seen.filter((m) => m.content === 'hourly beat').length, { timeout: 5_000 }).toBeGreaterThan(1)
  await new Promise((resolve) => setTimeout(resolve, 200))
  expect(seen.filter((m) => m.content === 'hourly beat')).toHaveLength(2)
  await owner.json(`/client/schedules/${s.id}`, { method: 'DELETE' })
})


// Turned on after a power cut, a computer may show any time until it has asked the network for it.
test('a computer just turned on: what was due waits until its clock is surely right; and a clock that is set is noticed within a minute', async () => {
  const waits = vi.spyOn(globalThis, 'setTimeout'), up = vi.spyOn(os, 'uptime')
  const armed = async (wait: number) => {
    waits.mockClear()
    ;(t.hub.schedules as unknown as { arm(): void }).arm()
    await waitFor(() => waits.mock.calls.some(([, ms]) => ms === wait))
  }
  up.mockReturnValue(10)
  await armed(80_000)
  up.mockReturnValue(100_000)
  await armed(60_000)
  up.mockRestore()
  waits.mockRestore()
})
