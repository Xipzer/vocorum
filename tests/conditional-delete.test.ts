// These requests run only against a new loopback hub. A revision belongs to one stored message.
import { afterAll, afterEach, beforeAll, expect, test, vi } from 'vitest'
import { P } from '../src/access.ts'
import { pairedDevice, startTestHub, TestDevice } from './helpers.ts'

let t: Awaited<ReturnType<typeof startTestHub>>, owner: TestDevice, reader: TestDevice, readerId: string
type Row = { id: string; channel_id: string; delete_revision: string; content: string }
const url = (c: string) => `/client/channels/${c}/messages`
const single = (m: Row) => `${url(m.channel_id)}/${m.id}`
const post = async (c: string, content = 'Before', device = owner): Promise<Row> => device.json(url(c), { method: 'POST', json: { content } })
const request = (m: Row, device = owner, json: unknown = { expected_revision: m.delete_revision }) =>
  device.fetch(`${single(m)}/delete-if-unchanged`, { method: 'POST', json })
const row = (m: Row) => t.hub.twin.prisma.message.findUniqueOrThrow({ where: { id: m.id } })
const counts = (c: string) => t.hub.twin.prisma.channel.findUniqueOrThrow({ where: { id: c }, select: { messageCount: true, lastMessageId: true, totalMessageSent: true } })
const chat = async (name: string): Promise<string> => (await owner.json(`/client/guilds/${t.config.guildId}/channels`, { method: 'POST', json: { name } })).id
const deleted: string[] = []
const observe = (m: Row) => () => deleted.filter(id => id === m.id).length
let stop: () => void

beforeAll(async () => {
  t = await startTestHub({ extensions: [] })
  stop = t.hub.twin.observeDispatches((type, data) => {
    if (type === 'MESSAGE_DELETE') deleted.push((data as { id: string }).id)
  })
  owner = await pairedDevice(t.hub)
  const login = 'fixture@example.test'
  const invite = await owner.json(`/client/guilds/${t.config.guildId}/invites`, { method: 'POST', json: { username: 'fixture' } })
  readerId = invite.user.id
  await t.hub.store.setProfile(readerId, { tailscaleLogin: login })
  await t.hub.refreshLogins()
  reader = new TestDevice(t.hub, { 'tailscale-user-login': login })
  await reader.pair(invite.code)
})
afterEach(() => { vi.restoreAllMocks() })
afterAll(async () => { stop?.(); await t?.cleanup() })

test('the original revision survives history reads; an edit after the client read refuses deletion and can be refreshed', async () => {
  const c = await chat('edited'), m = await post(c)
  const [selected] = (await owner.json(url(c))).messages
  const events = observe(m)
  const edited = await owner.json(single(m), { method: 'PATCH', json: { content: 'Corrected' } })
  const kept = await row(m), before = await counts(c)
  expect((await request(selected)).status).toBe(409)
  expect(await row(m)).toEqual(kept)
  expect(await counts(c)).toEqual(before)
  expect(events()).toBe(0)
  expect((await owner.json('/client/state')).features).toContain('delete-if-unchanged')
  expect(m.delete_revision).toMatch(/^[0-9a-f]{64}$/)
  expect(selected.delete_revision).toBe(m.delete_revision)
  expect(edited.delete_revision).not.toBe(m.delete_revision)
  expect(await owner.json(single(m))).toMatchObject({ id: m.id, content: 'Corrected', delete_revision: edited.delete_revision })
})

test('an edit between the hub read and write wins, even if the edit clock did not advance', async () => {
  const c = await chat('second-writer'), m = await post(c)
  const before = await counts(c), events = observe(m)
  const remove = t.hub.twin.simulateUserMessageDelete.bind(t.hub.twin)
  vi.spyOn(t.hub.twin, 'simulateUserMessageDelete').mockImplementationOnce(async input => {
    await t.hub.twin.prisma.message.update({ where: { id: m.id }, data: { content: 'Later version' } })
    return remove(input)
  })
  expect((await request(m)).status).toBe(409)
  expect(await row(m)).toMatchObject({ content: 'Later version', editedTimestamp: null })
  expect(await counts(c)).toEqual(before)
  expect(events()).toBe(0)
})

test('a lost grant before commit rolls back both writes and emits no delete', async () => {
  const c = await chat('lost-grant'), m = await post(c)
  const before = await counts(c), kept = await row(m), events = observe(m)
  const current = t.hub.auth.requireDevice.bind(t.hub.auth)
  const remove = t.hub.twin.simulateUserMessageDelete.bind(t.hub.twin)
  vi.spyOn(t.hub.twin, 'simulateUserMessageDelete').mockImplementationOnce(input => {
    vi.spyOn(t.hub.auth, 'requireDevice').mockImplementationOnce(async req => {
      const device = await current(req)
      t.hub.access.invalidate()
      return device
    })
    return remove(input)
  })
  expect((await request(m)).status).toBe(409)
  expect(await row(m)).toEqual(kept)
  expect(await counts(c)).toEqual(before)
  expect(events()).toBe(0)
})

test('duplicate submissions delete once, including the count, tail and event; plain DELETE still works', async () => {
  const c = await chat('duplicate'), earlier = await post(c), m = await post(c)
  const events = observe(m)
  const responses = await Promise.all([request(m), request(m)])
  expect(responses.map(r => r.status).sort()).toEqual([204, 404])
  expect((await request(m)).status).toBe(404)
  expect(events()).toBe(1)
  expect(await counts(c)).toEqual({ messageCount: 1, totalMessageSent: 2, lastMessageId: earlier.id })
  expect((await owner.fetch(single(earlier), { method: 'DELETE' })).status).toBe(204)
  expect(await counts(c)).toEqual({ messageCount: 0, totalMessageSent: 2, lastMessageId: null })
})

test('wrong revisions, incomplete requests, thread aliases and missing rights fail closed', async () => {
  const c = await chat('rights'), m = await post(c), other = await post(c)
  for (const body of [{}, { expected_revision: null }, { expected_revision: '' }, { expected_revision: 2 }, { expected_revision: m.delete_revision, force: true }]) {
    expect((await request(m, owner, body)).status).toBe(400)
  }
  expect((await request({ ...m, delete_revision: other.delete_revision })).status).toBe(409)
  expect((await request(m, reader)).status).toBe(403)
  const thread = await t.hub.twin.simulateChannelCreate({ guildId: t.config.guildId, name: 'child', type: 11, parentId: c })
  await t.hub.twin.prisma.channel.update({ where: { id: thread.id }, data: { starterMessageId: m.id } })
  const alias = { ...m, channel_id: thread.id }
  expect((await request(alias)).status).toBe(404)
  expect((await owner.fetch(single(alias))).status).toBe(404)
  const permission = `/client/channels/${c}/permissions/${readerId}`
  await owner.json(permission, { method: 'PUT', json: { type: 1, allow: String(P.MANAGE_MESSAGES), deny: String(P.READ_MESSAGE_HISTORY) } })
  expect((await reader.fetch(single(m))).status).toBe(403)
  expect((await request(m, reader)).status).toBe(403)
  expect(await counts(c)).toMatchObject({ messageCount: 2 })
  await owner.json(permission, { method: 'PUT', json: { type: 1, allow: String(P.MANAGE_MESSAGES | P.READ_MESSAGE_HISTORY), deny: '0' } })
  expect((await request(m, reader)).status).toBe(204)
  expect((await request(await post(c, 'Own', reader), reader)).status).toBe(204)
})

test('attachment and embed edits invalidate revisions; reactions do not', async () => {
  const c = await chat('revision'), m = await post(c)
  const update = (data: { attachments?: string; embeds?: string }) => t.hub.twin.prisma.message.update({ where: { id: m.id }, data })
  await update({ attachments: JSON.stringify([{ id: '12', filename: 'fixture.txt', size: 10 }]) })
  expect((await request(m)).status).toBe(409)
  const withFile = await owner.json(single(m))
  await update({ embeds: JSON.stringify([{ type: 'rich', title: 'New preview' }]) })
  expect((await request(withFile)).status).toBe(409)
  const withPreview = await owner.json(single(m))
  await t.hub.twin.prisma.reaction.create({ data: { userId: readerId, messageId: m.id, emoji: 'test' } })
  expect((await request(withPreview)).status).toBe(204)
})
