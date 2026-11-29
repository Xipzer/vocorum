// Bookmarks (Discord's saved messages): private to each person, live on all their devices,
// gone with the message or with the right to read it.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { WebSocket } from 'ws'
import { generateSnowflake } from 'discord-digital-twin/src'
import { P } from '../src/access.ts'
import { HubStore } from '../src/store.ts'
import { startDemoBot } from './demo-bot.ts'
import { LOGIN, pairedDevice, startTestHub, TestDevice, waitFor } from './helpers.ts'

let t: Awaited<ReturnType<typeof startTestHub>>
let demo: Awaited<ReturnType<typeof startDemoBot>>
let laptop: TestDevice
let phone: TestDevice
let member: TestDevice
let memberId: string
const phoneEvents: Array<{ t: string; d: any }> = []
const memberEvents: Array<{ t: string; d: any }> = []
const ids = async (device: TestDevice) => ((await device.json('/client/bookmarks')).bookmarks as Array<{ message: { id: string } }>).map((b) => b.message.id)

async function listen(device: TestDevice, login: string, events: Array<{ t: string; d: any }>) {
  const ws = new WebSocket(`ws://127.0.0.1:${t.hub.port}/client/events`, { headers: { origin: device.origin, cookie: device.cookie!, 'tailscale-user-login': login } })
  ws.on('message', (raw) => void events.push(JSON.parse(String(raw))))
  await new Promise((resolve) => ws.once('open', resolve))
}

beforeAll(async () => {
  t = await startTestHub({ extensions: [] })
  laptop = await pairedDevice(t.hub, 'laptop')
  phone = await pairedDevice(t.hub, 'phone')
  demo = await startDemoBot(t.hub)
  const invite = await laptop.json(`/client/guilds/${t.config.guildId}/invites`, { method: 'POST', json: { username: 'reader' } })
  memberId = invite.user.id
  const login = 'bookmark-reader@example.test'
  await t.hub.store.setProfile(memberId, { tailscaleLogin: login })
  await t.hub.refreshLogins()
  member = new TestDevice(t.hub, { 'tailscale-user-login': login })
  await member.pair(invite.code)
  await listen(phone, LOGIN, phoneEvents)
  await listen(member, login, memberEvents)
}, 60_000)

afterAll(async () => {
  await demo?.stop()
  await t?.cleanup()
})

test('a bookmark made on one device appears on another, newest first, and goes from both', async () => {
  const first = await demo.website.send('Ship the landing page on Friday.')
  const second = await demo.website.send('The logo files are in the shared drive.')
  const saved = await laptop.json(`/client/bookmarks/${demo.website.id}/${first.id}`, { method: 'PUT' })
  expect(saved).toMatchObject({ message: { id: first.id, content: 'Ship the landing page on Friday.' }, channel: { id: demo.website.id } })
  expect(typeof saved.saved_at).toBe('string')
  const live = await waitFor(() => phoneEvents.find((e) => e.t === 'SAVED_MESSAGE_CREATE' && e.d.message.id === first.id))
  expect(live.d.channel.id).toBe(demo.website.id)
  await new Promise((resolve) => setTimeout(resolve, 5))
  await phone.json(`/client/bookmarks/${demo.website.id}/${second.id}`, { method: 'PUT' })
  // Twice is once.
  await phone.json(`/client/bookmarks/${demo.website.id}/${second.id}`, { method: 'PUT' })
  expect(await ids(laptop)).toEqual([second.id, first.id])
  expect(await ids(phone)).toEqual([second.id, first.id])

  expect((await laptop.fetch(`/client/bookmarks/${demo.website.id}/${second.id}`, { method: 'DELETE' })).status).toBe(204)
  await waitFor(() => phoneEvents.find((e) => e.t === 'SAVED_MESSAGE_DELETE' && e.d.message_id === second.id))
  expect(await ids(phone)).toEqual([first.id])
})

test('a deleted message drops its bookmark on every device', async () => {
  const doomed = await demo.website.send('Draft numbers, delete me later.')
  await laptop.json(`/client/bookmarks/${demo.website.id}/${doomed.id}`, { method: 'PUT' })
  expect(await ids(phone)).toContain(doomed.id)
  await doomed.delete()
  await waitFor(() => phoneEvents.find((e) => e.t === 'SAVED_MESSAGE_DELETE' && e.d.message_id === doomed.id))
  expect(await ids(phone)).not.toContain(doomed.id)
  expect((await t.hub.store.bookmarks(t.config.ownerUserId)).map((b) => b.messageId)).not.toContain(doomed.id)
})

test('another person cannot read, remove or learn of your bookmarks', async () => {
  const note = await demo.website.send('Owner-only reading list.')
  await laptop.json(`/client/bookmarks/${demo.website.id}/${note.id}`, { method: 'PUT' })
  expect(await ids(member)).toEqual([])
  expect(memberEvents.some((e) => e.t.startsWith('SAVED_MESSAGE'))).toBe(false)
  expect((await member.fetch(`/client/bookmarks/${demo.website.id}/${note.id}`, { method: 'DELETE' })).status).toBe(204)
  expect(await ids(laptop)).toContain(note.id)
  // Their own bookmark of the same message is theirs alone.
  await member.json(`/client/bookmarks/${demo.website.id}/${note.id}`, { method: 'PUT' })
  expect(await ids(member)).toEqual([note.id])
  expect(phoneEvents.filter((e) => e.t === 'SAVED_MESSAGE_CREATE' && e.d.message.id === note.id)).toHaveLength(1)
})

test('losing access hides a bookmark and restoring it brings it back; a deleted message drops it for good', async () => {
  const kept = await demo.kimaki.send('Kimaki release notes.')
  await member.json(`/client/bookmarks/${demo.kimaki.id}/${kept.id}`, { method: 'PUT' })
  expect(await ids(member)).toContain(kept.id)
  const overwrite = `/client/channels/${demo.kimaki.id}/permissions/${memberId}`
  await laptop.json(overwrite, { method: 'PUT', json: { type: 1, allow: '0', deny: String(P.VIEW_CHANNEL) } })
  // Hidden, not lost: a role edit or a re-permissioned channel can give it back.
  expect(await ids(member)).not.toContain(kept.id)
  expect((await t.hub.store.bookmarks(memberId)).map((b) => b.messageId)).toContain(kept.id)
  expect((await member.fetch(`/client/bookmarks/${demo.kimaki.id}/${kept.id}`, { method: 'PUT' })).status).toBe(404)
  // Nothing about a hidden bookmark reaches their devices, even when its message changes.
  const before = memberEvents.length
  await kept.edit('Kimaki release notes, revised.')
  await waitFor(() => phoneEvents.find((e) => e.t === 'MESSAGE_UPDATE' && e.d.id === kept.id))
  expect(memberEvents.slice(before).filter((e) => e.t.startsWith('SAVED_MESSAGE') || JSON.stringify(e.d ?? {}).includes(kept.id))).toEqual([])
  await laptop.fetch(overwrite, { method: 'DELETE' })
  expect(await ids(member)).toContain(kept.id)
  // The owner's bookmark of the same message is separate.
  await laptop.json(`/client/bookmarks/${demo.kimaki.id}/${kept.id}`, { method: 'PUT' })
  expect(await ids(laptop)).toContain(kept.id)
  // Deleted while hidden: gone for good, and the person hears nothing of it.
  await laptop.json(overwrite, { method: 'PUT', json: { type: 1, allow: '0', deny: String(P.VIEW_CHANNEL) } })
  expect(await ids(member)).not.toContain(kept.id)
  const hiddenBefore = memberEvents.length
  await kept.delete()
  await waitFor(() => phoneEvents.find((e) => e.t === 'SAVED_MESSAGE_DELETE' && e.d.message_id === kept.id))
  expect((await t.hub.store.bookmarks(memberId)).map((b) => b.messageId)).not.toContain(kept.id)
  expect(memberEvents.slice(hiddenBefore).some((e) => e.t === 'SAVED_MESSAGE_DELETE')).toBe(false)
  await laptop.fetch(overwrite, { method: 'DELETE' })
  expect(await ids(member)).not.toContain(kept.id)
})

test('a bookmark whose message went while the hub was not watching is dropped when the list loads', async () => {
  const note = await demo.website.send('Gone behind the hub\'s back.')
  await member.json(`/client/bookmarks/${demo.website.id}/${note.id}`, { method: 'PUT' })
  // As if deleted by an older build, without the hub's cleanup.
  await t.hub.twin.prisma.message.delete({ where: { id: note.id } })
  expect((await t.hub.store.bookmarks(memberId)).map((b) => b.messageId)).toContain(note.id)
  expect(await ids(member)).not.toContain(note.id)
  expect((await t.hub.store.bookmarks(memberId)).map((b) => b.messageId)).not.toContain(note.id)
  await waitFor(() => memberEvents.find((e) => e.t === 'SAVED_MESSAGE_DELETE' && e.d.message_id === note.id))
})

test('a hub database from before bookmarks gains the table and keeps everything else; migrating again changes nothing', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bookmarks-'))
  try {
    const url = `file:${path.join(dir, 'hub.db')}`
    const before = new HubStore(url)
    await before.migrate()
    await before.setFavourite('7', '42', true)
    // As an older build left it: no bookmarks table or its indexes.
    await before.db.execute('DROP TABLE user_bookmarks')
    before.db.close()
    const store = new HubStore(url)
    await store.migrate()
    expect(await store.favourites('7')).toEqual(['42'])
    expect(await store.bookmarks('7')).toEqual([])
    expect(await store.setBookmark('7', '42', '100', true, 1000)).toBe(true)
    await store.migrate()
    expect(await store.bookmarks('7')).toEqual([{ messageId: '100', channelId: '42', savedAt: 1000 }])
    const indexes = (await store.db.execute("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'user_bookmarks' AND name NOT LIKE 'sqlite_%' ORDER BY name")).rows.map((r) => r['name'])
    expect(indexes).toEqual(['user_bookmarks_channel', 'user_bookmarks_message'])
    store.db.close()
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('a person keeps at most a fixed number of bookmarks; one more is refused until one is removed', async () => {
  const { BOOKMARKS_MAX } = await import('../src/store.ts')
  const room = (await laptop.json(`/client/guilds/${t.config.guildId}/channels`, { method: 'POST', json: { name: 'many-bookmarks' } })).id as string
  const base = BigInt(generateSnowflake())
  const many = Array.from({ length: BOOKMARKS_MAX + 2 }, (_, i) => String(base + BigInt(i + 1)))
  await t.hub.twin.prisma.message.createMany({ data: many.map((id, i) => ({ id, channelId: room, authorId: t.config.ownerUserId, content: `note ${i}` })) })
  const mine = (await laptop.json('/client/bookmarks')).bookmarks.length as number
  const put = (id: string) => laptop.fetch(`/client/bookmarks/${room}/${id}`, { method: 'PUT' })
  // Saved the way an earlier release let them be: as many as there was room for, one by one for the last.
  const room_left = BOOKMARKS_MAX - mine
  await t.hub.store.db.batch(many.slice(0, room_left - 1).map((id, i) => ({ sql: 'INSERT INTO user_bookmarks (user_id, message_id, channel_id, created_at) VALUES (?, ?, ?, ?)', args: [t.config.ownerUserId, id, room, Date.now() + i] })), 'write')
  expect((await put(many[room_left - 1]!)).status).toBe(200)
  const full = (await laptop.json('/client/bookmarks')).bookmarks as Array<{ message: { id: string } }>
  expect(full).toHaveLength(BOOKMARKS_MAX)
  // One more is refused and says why; saving one already saved is still fine.
  const refused = await put(many[room_left]!)
  expect(refused.status).toBe(400)
  expect(((await refused.json()) as { error: string }).error).toContain(String(BOOKMARKS_MAX))
  expect((await put(many[0]!)).status).toBe(200)
  expect((await laptop.json('/client/bookmarks')).bookmarks).toHaveLength(BOOKMARKS_MAX)
  // Room again after removing one.
  expect((await laptop.fetch(`/client/bookmarks/${room}/${many[0]}`, { method: 'DELETE' })).status).toBe(204)
  expect((await put(many[room_left]!)).status).toBe(200)
  // More rows than the limit, from before there was one: the newest are listed, and the rest can still be removed.
  await t.hub.store.db.execute({ sql: 'INSERT INTO user_bookmarks (user_id, message_id, channel_id, created_at) VALUES (?, ?, ?, 1)', args: [t.config.ownerUserId, many[room_left + 1]!, room] })
  const listed = (await laptop.json('/client/bookmarks')).bookmarks as Array<{ message: { id: string } }>
  expect(listed).toHaveLength(BOOKMARKS_MAX)
  expect(listed.some((b) => b.message.id === many[room_left + 1])).toBe(false)
  expect((await laptop.fetch(`/client/bookmarks/${room}/${many[room_left + 1]}`, { method: 'DELETE' })).status).toBe(204)
  await laptop.fetch(`/client/channels/${room}`, { method: 'DELETE' })
}, 60_000)
