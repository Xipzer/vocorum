// Dismissed mentions (src/search.ts, POST /client/mentions/dismiss): gone from a person's list and
// counts on every device, theirs alone, and back with restore.
import WebSocket from 'ws'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { startDemoBot } from './demo-bot.ts'
import { LOGIN, pairedDevice, startTestHub, TestDevice, waitFor } from './helpers.ts'

let t: Awaited<ReturnType<typeof startTestHub>>
let demo: Awaited<ReturnType<typeof startDemoBot>>
let owner: TestDevice, member: TestDevice, memberId: string, socket: WebSocket
const frames: Array<{ t: string; d: { message_ids?: string[]; mentions?: Record<string, number> } }> = []
const inbox = async (who: TestDevice) => ((await who.json('/client/inbox')) as { mentions: Array<{ message: { id: string } }> }).mentions.map((m) => m.message.id)
const counts = async (who: TestDevice) => ((await who.json('/client/state')) as { mentions: Record<string, number> }).mentions
const post = (who: TestDevice, path: string, json: unknown) => who.fetch(`/client/mentions/${path}`, { method: 'POST', json })

beforeAll(async () => {
  t = await startTestHub({ extensions: [] })
  owner = await pairedDevice(t.hub)
  demo = await startDemoBot(t.hub)
  const invite = await owner.json(`/client/guilds/${t.config.guildId}/invites`, { method: 'POST', json: { username: 'reader' } })
  memberId = invite.user.id
  const login = 'dismiss-reader@example.test'
  await t.hub.store.setProfile(memberId, { tailscaleLogin: login })
  await t.hub.refreshLogins()
  member = new TestDevice(t.hub, { 'tailscale-user-login': login })
  await member.pair(invite.code)
  socket = new WebSocket(`ws://127.0.0.1:${t.hub.port}/client/events`, { headers: { origin: owner.origin, cookie: owner.cookie!, 'tailscale-user-login': LOGIN } })
  socket.on('message', (raw) => frames.push(JSON.parse(String(raw))))
  await waitFor(() => frames.some((f) => f.t === 'HELLO'))
})

afterAll(async () => {
  socket?.close()
  await demo?.stop()
  await t?.cleanup()
})

test('a dismissed mention leaves his list and counts on every device, not the other person`s; restore brings it back', async () => {
  const both = `<@${t.config.ownerUserId}> <@${memberId}>`
  const a = await demo.thread.send(`${both} first`), b = await demo.thread.send(`${both} second`), c = await demo.website.send(`${both} elsewhere`), d = await demo.website.send(`${both} newest`)
  await t.hub.search.flush()
  expect(await inbox(owner)).toEqual(expect.arrayContaining([a.id, b.id, c.id, d.id]))
  expect(((await owner.json('/client/state')) as { features: string[] }).features).toContain('mentions-dismiss')
  const before = await counts(owner)
  expect([before[demo.thread.id], before[demo.website.id]]).toEqual([2, 2])

  // One message.
  const one = (await (await post(owner, 'dismiss', { message_ids: [a.id] })).json()) as { message_ids: string[]; mentions: Record<string, number> }
  expect(one.message_ids).toEqual([a.id])
  expect(one.mentions[demo.thread.id]).toBe(1)
  expect(await inbox(owner)).not.toContain(a.id)
  expect((await counts(owner))[demo.thread.id]).toBe(1)
  // His other devices hear of it with the new counts; the other person keeps theirs.
  await waitFor(() => frames.some((f) => f.t === 'MENTIONS_DISMISSED'))
  expect(frames.find((f) => f.t === 'MENTIONS_DISMISSED')!.d).toEqual(one)
  expect(await inbox(member)).toEqual(expect.arrayContaining([a.id, b.id, c.id, d.id]))
  expect((await counts(member))[demo.thread.id]).toBe(2)

  // A whole chat, then everything older than the newest in one server.
  expect(((await (await post(owner, 'dismiss', { channel_id: demo.thread.id })).json()) as { message_ids: string[] }).message_ids).toEqual([b.id])
  const older = (await (await post(owner, 'dismiss', { before: d.id, guild_id: t.config.guildId })).json()) as { message_ids: string[] }
  expect(older.message_ids).toEqual([c.id])
  expect(await inbox(owner)).toEqual([d.id])
  expect((await counts(owner))[demo.thread.id]).toBeUndefined()
  // Dismissed stays dismissed when its message is indexed again (an edit), and for the other person it is still there.
  await c.edit(`${both} elsewhere, edited`)
  await t.hub.search.flush()
  expect(await inbox(owner)).toEqual([d.id])
  expect(await inbox(member)).toContain(c.id)

  // Undo: exactly what a dismissal answered.
  expect(((await (await post(owner, 'restore', { message_ids: older.message_ids })).json()) as { message_ids: string[] }).message_ids).toEqual([c.id])
  expect(await inbox(owner)).toEqual(expect.arrayContaining([c.id, d.id]))
  expect(await inbox(owner)).toHaveLength(2)
  await waitFor(() => frames.some((f) => f.t === 'MENTIONS_RESTORED'))
  // A whole chat back.
  await post(owner, 'restore', { channel_id: demo.thread.id })
  expect(await inbox(owner)).toEqual(expect.arrayContaining([a.id, b.id, c.id, d.id]))

  // Refused: more than one shape, a bad id, a chat he cannot see.
  expect((await post(owner, 'dismiss', { message_ids: [a.id], channel_id: demo.thread.id })).status).toBe(400)
  expect((await post(owner, 'dismiss', {})).status).toBe(400)
  expect((await post(owner, 'dismiss', { message_ids: ['x'] })).status).toBe(400)
  expect((await post(owner, 'dismiss', { channel_id: '1' })).status).toBe(404)
  // Dismissed, then the mention is edited out of the message: restore has nothing to bring back and says so.
  await post(owner, 'dismiss', { message_ids: [b.id] })
  await b.edit('second, no longer mentioning anyone')
  await t.hub.search.flush()
  const sent = frames.filter((f) => f.t === 'MENTIONS_RESTORED').length
  expect(((await (await post(owner, 'restore', { message_ids: [b.id] })).json()) as { message_ids: string[] }).message_ids).toEqual([])
  expect(frames.filter((f) => f.t === 'MENTIONS_RESTORED')).toHaveLength(sent)
  expect(await inbox(owner)).not.toContain(b.id)
  // A deleted message takes its dismissal with it.
  await post(owner, 'dismiss', { message_ids: [a.id] })
  await a.delete()
  await waitFor(async () => (await t.hub.store.db.execute({ sql: 'SELECT COUNT(*) AS n FROM mention_dismissals WHERE message_id = ?', args: [a.id] })).rows[0]!['n'] === 0)
})
