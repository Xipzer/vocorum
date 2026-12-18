import { afterAll, beforeAll, expect, test } from 'vitest'
import WebSocket from 'ws'
import { LOGIN, pairedDevice, startTestHub, TestDevice, waitFor } from './helpers.ts'
import { P } from '../src/access.ts'
import { snowflake } from '../src/config.ts'

type Count = { id: number; count: number; me_voted: boolean }
type Row = { id: string; poll?: { results: { answer_counts: Count[] } }; message_snapshots?: { message: Row }[] }
type Frame = { t: string; d: Row }
let t: Awaited<ReturnType<typeof startTestHub>>, owner: TestDevice, other: TestDevice, channel: string, peer: string
const sockets: WebSocket[] = []
const views = new Map<TestDevice, Frame[]>()
const endpoint = () => `/client/channels/${channel}/messages`
const read = async (reader: TestDevice, id: string) => (await reader.json<{ messages: Row[] }>(endpoint())).messages.find(m => m.id === id)!
const poll = (count: number) => ({
  question: { text: 'Which day?' }, expiry: null, allow_multiselect: false,
  answers: [1, 2].map(answer_id => ({ answer_id, poll_media: { text: `Day ${answer_id}` } })),
  results: { is_finalized: false, answer_counts: [{ id: 1, count, me_voted: true }, { id: 2, count: 3, me_voted: false }] },
})
const neutral = (count: number) => [{ id: 1, count, me_voted: false }, { id: 2, count: 3, me_voted: false }]
const author = snowflake()
const imported = async (id: string, count: number) => t.hub.mirror.message(null, {
  id, channel_id: channel, author: { id: author, username: 'Sample', bot: true }, content: `Version ${count}`,
  poll: poll(count), message_snapshots: [{ message: { content: 'First snapshot', poll: poll(9) } }, { message: { content: 'Second snapshot', poll: poll(11) } }],
})
const live = (reader: TestDevice, type: string, id: string) => waitFor(() => views.get(reader)?.find(f => f.t === type && f.d?.id === id)?.d)

beforeAll(async () => {
  t = await startTestHub({ extensions: [] })
  owner = await pairedDevice(t.hub)
  channel = (await owner.json('/client/state')).channels.find((c: { name: string }) => c.name === 'general').id
  const invite = await owner.json(`/client/guilds/${t.config.guildId}/invites`, { method: 'POST', json: { username: 'reader' } })
  peer = invite.user.id
  const login = 'reader@example.test'
  await t.hub.store.setProfile(peer, { tailscaleLogin: login })
  await t.hub.refreshLogins()
  other = new TestDevice(t.hub, { 'tailscale-user-login': login })
  await other.pair(invite.code)
  for (const reader of [owner, other]) {
    const frames: Frame[] = []
    views.set(reader, frames)
    const ws = new WebSocket(`ws://127.0.0.1:${t.hub.port}/client/events`, { headers: { origin: reader.origin, cookie: reader.cookie!, 'tailscale-user-login': reader === owner ? LOGIN : login } })
    sockets.push(ws)
    ws.on('message', raw => frames.push(JSON.parse(String(raw))))
    await waitFor(() => frames.some(f => f.t === 'HELLO'))
  }
})
afterAll(async () => {
  for (const socket of sockets) socket.terminate()
  await t?.cleanup()
})

test('both readers see neutral imported counts on create, edit, reload and forwarded snapshots', async () => {
  const id = snowflake()
  for (const [event, count] of [['MESSAGE_CREATE', 4], ['MESSAGE_UPDATE', 6]] as const) {
    await imported(id, count)
    for (const reader of [owner, other]) {
      for (const row of [await live(reader, event, id), await read(reader, id)]) {
        expect.soft(row.poll?.results.answer_counts).toEqual(neutral(count))
        expect.soft(row.message_snapshots?.map(s => s.message.poll?.results.answer_counts)).toEqual([neutral(9), neutral(11)])
      }
      expect((await reader.json(`${endpoint()}/${id}/poll`)).results.answer_counts).toEqual(neutral(count))
    }
  }
  const forward = await owner.json<Row>(endpoint(), { method: 'POST', json: { message_reference: { type: 1, channel_id: channel, message_id: id } } })
  for (const row of [forward, await live(owner, 'MESSAGE_CREATE', forward.id), await live(other, 'MESSAGE_CREATE', forward.id), await read(other, forward.id)]) {
    expect.soft(row.message_snapshots?.[0]?.message.poll?.results.answer_counts).toEqual(neutral(9))
  }
  const raw = await t.hub.twin.prisma.message.findUniqueOrThrow({ where: { id } })
  expect(JSON.parse(raw.extra!).poll.results.answer_counts[0].me_voted).toBe(true)
  expect((await other.fetch(`${endpoint()}/${id}/poll`, { method: 'PUT', json: { answers: [1] } })).status).toBe(403)
})

test('local ballots stay personal and a withdrawn reader receives no further poll', async () => {
  const local = await t.hub.twin.simulateUserMessage({ channelId: channel, userId: t.config.ownerUserId, content: 'Local', extra: { poll: poll(4) } })
  const path = `${endpoint()}/${local.id}/poll`
  await owner.json(path, { method: 'PUT', json: { answers: [1] } })
  await other.json(path, { method: 'PUT', json: { answers: [2] } })
  for (const reader of [owner, other]) {
    const answers = [{ id: 1, count: 5, me_voted: reader === owner }, { id: 2, count: 4, me_voted: reader === other }]
    expect((await reader.json(path)).results.answer_counts).toEqual(answers)
    expect((await read(reader, local.id)).poll?.results.answer_counts).toEqual(answers)
    expect.soft((await live(reader, 'MESSAGE_CREATE', local.id)).poll?.results.answer_counts).toEqual(neutral(4))
  }
  await owner.json(`/client/channels/${channel}/permissions/${peer}`, { method: 'PUT', json: { type: 1, allow: '0', deny: String(P.VIEW_CHANNEL) } })
  const hidden = snowflake()
  await imported(hidden, 7)
  await imported(hidden, 8)
  await live(owner, 'MESSAGE_UPDATE', hidden)
  await t.hub.events.flush()
  expect(views.get(other)?.some(f => f.d?.id === hidden)).toBe(false)
  expect([403,404]).toContain((await other.fetch(path)).status)
})
