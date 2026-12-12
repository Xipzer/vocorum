// Test fixtures (src/fixtures.ts): a hub-made category marked as one leaves every list the hub
// sends, with its channels and their threads, for everyone; fetched by id it still opens. Only the
// owner marks, and never a channel from Discord, copied to Discord, or a machine's.
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import WebSocket from 'ws'
import { LOGIN, TestDevice, pairedDevice, startTestHub, waitFor } from './helpers.ts'

type Row = { id: string; name?: string; channel_id?: string }
let t: Awaited<ReturnType<typeof startTestHub>>, owner: TestDevice, member: TestDevice, memberId = '', ownerId = '', token = ''
let category = '', channel = '', thread = '', general = '', starter = '', inThread = ''
const WORD = 'zebrafixtureword'
const post = (device: TestDevice, id: string, content: string) => device.json(`/client/channels/${id}/messages`, { method: 'POST', json: { content } })
const mark = (id: string, fixture = true, device = owner) => device.fetch('/client/fixtures', { method: 'PUT', json: { channel_id: id, fixture } })
const hidden = (ids: string[]) => [category, channel, thread].filter((id) => ids.includes(id))

beforeAll(async () => {
  t = await startTestHub({ extensions: [] })
  const minted = await t.hub.store.addBot('desktop')
  token = `${minted.clientId}:${minted.secret}`
  await t.hub.reload()
  owner = await pairedDevice(t.hub)
  const invite = await owner.json(`/client/guilds/${t.config.guildId}/invites`, { method: 'POST', json: { username: 'reader' } })
  memberId = invite.user.id
  await t.hub.store.setProfile(memberId, { tailscaleLogin: 'reader@example.test' })
  await t.hub.reload()
  member = new TestDevice(t.hub, { 'tailscale-user-login': 'reader@example.test' })
  await member.pair(invite.code)
  const state = await owner.json('/client/state')
  ownerId = state.me.id
  general = state.channels.find((c: Row) => c.name === 'general').id
  const g = t.config.guildId
  category = (await owner.json(`/client/guilds/${g}/channels`, { method: 'POST', json: { name: 'Test fixtures', type: 4 } })).id
  channel = (await owner.json(`/client/guilds/${g}/channels`, { method: 'POST', json: { name: 'devices-fixtures', type: 0, parent_id: category } })).id
  starter = (await post(owner, channel, 'Test thread for device tests')).id
  thread = (await owner.json(`/client/channels/${channel}/messages/${starter}/threads`, { method: 'POST', json: { name: 'devices-fixture-7f3a91' } })).id
  inThread = (await post(owner, thread, `<@${memberId}> ${WORD} in the fixture`)).id
  await post(owner, general, `<@${memberId}> ${WORD} in general`)
  // What a person keeps about a chat: a favourite, a bookmark, a read mark, a mute.
  for (const device of [owner, member]) {
    await device.fetch(`/client/favourites/${channel}`, { method: 'PUT' })
    await device.fetch(`/client/bookmarks/${thread}/${inThread}`, { method: 'PUT' })
    await device.fetch('/client/read', { method: 'PUT', json: { read: { [channel]: starter } } })
  }
  // Muted by the owner only: the member's pushes below are not held by a mute.
  await owner.fetch(`/client/notifications/${channel}`, { method: 'PUT', json: { muted_until: Date.UTC(2100, 0, 1) } })
})
afterAll(async () => {
  await t?.cleanup()
})

test('before the mark the fixture is listed like any channel', async () => {
  const state = await member.json('/client/state')
  expect(hidden([...state.channels, ...state.threads].map((c: Row) => c.id))).toEqual([category, channel, thread])
  expect(Object.keys(state.mentions)).toContain(thread)
})

test('only the owner marks, only a channel or category, and only one made on the hub', async () => {
  expect((await mark(category, true, member)).status).toBe(403)
  expect((await member.fetch('/client/fixtures')).status).toBe(403)
  expect((await mark(thread)).status).toBe(400)
  expect((await mark('920000000000009999')).status).toBe(404)
  // A machine's category, and a channel in it: its agents'.
  const machine = (await owner.json(`/client/guilds/${t.config.guildId}/channels`, { method: 'POST', json: { name: 'Kimaki desktop', type: 4 } })).id
  const project = (await owner.json(`/client/guilds/${t.config.guildId}/channels`, { method: 'POST', json: { name: 'project', type: 0, parent_id: machine } })).id
  expect(t.hub.sessions.machineOf('Kimaki desktop')).toBe('desktop')
  const refusedMachine = await mark(machine)
  expect(refusedMachine.status).toBe(400)
  expect(await refusedMachine.text()).toContain("machine's")
  expect((await mark(project)).status).toBe(400)
  // From Discord: a mirrored channel.
  const mirror = (p: string, body: unknown) => fetch(`${t.hub.localUrl}/hub/mirror${p}`, { method: 'PUT', headers: { authorization: `Bot ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(body) })
  expect((await mirror('/guilds/910000000000000201', { name: 'Discord side' })).status).toBe(200)
  expect((await mirror('/channels/920000000000000201', { guild_id: '910000000000000201', type: 0, name: 'from-discord' })).status).toBe(200)
  expect((await mark('920000000000000201')).status).toBe(400)
  // A hub channel holding a message mirrored from Discord.
  const plain = (await owner.json(`/client/guilds/${t.config.guildId}/channels`, { method: 'POST', json: { name: 'plain', type: 0 } })).id
  expect((await mirror('/messages/950000000000000201', { channel_id: plain, author: { id: '900000000000000009', username: 'someone' }, content: 'from Discord', timestamp: new Date().toISOString() })).status).toBe(200)
  const refusedDiscord = await mark(plain)
  expect(refusedDiscord.status).toBe(400)
  expect(await refusedDiscord.text()).toContain('Discord')
  // A hub channel copied to Discord.
  const copied = (await owner.json(`/client/guilds/${t.config.guildId}/channels`, { method: 'POST', json: { name: 'copied', type: 0 } })).id
  await owner.json('/client/discord-copy', { method: 'PUT', json: { scope: copied, copy: true } })
  expect((await mark(copied)).status).toBe(400)
  // Not shown to be the hub's own: an empty channel the twin holds, as a mirror would make it, with no
  // message to tell where it came from. Refused by proof, not passed for want of a sign of Discord.
  const untracked = await t.hub.twin.mirrorChannel({ id: '920000000000000301', guildId: t.config.guildId, type: 0, name: 'untracked' })
  const refusedUntracked = await mark(untracked.id)
  expect(refusedUntracked.status).toBe(400)
  expect(await refusedUntracked.text()).toContain('made before fixtures were tracked: make a new one')
  expect((await owner.json('/client/fixtures')).fixtures).toEqual([])
})

test('a marked category takes its channels and their threads out of every list, for everyone', async () => {
  const pushes = vi.spyOn(t.hub.notifications, 'pushAll').mockResolvedValue({} as never)
  const marked = await mark(category)
  expect(marked.status).toBe(200)
  expect(((await marked.json()) as { fixtures: Array<{ channels: Row[] }> }).fixtures[0]!.channels.map((c: Row) => c.id).sort()).toEqual([category, channel, thread].sort())
  // Twice is the same (the rig marks on every run).
  expect((await mark(category)).status).toBe(200)
  for (const device of [owner, member]) {
    const state = await device.json('/client/state')
    expect(hidden(state.channels.map((c: Row) => c.id))).toEqual([])
    expect(hidden(state.threads.map((c: Row) => c.id))).toEqual([])
    expect(hidden(Object.keys(state.mentions))).toEqual([])
    expect(hidden(Object.keys(state.read))).toEqual([])
    expect(hidden(state.favourites)).toEqual([])
    expect(hidden(Object.keys(state.history.versions))).toEqual([])
    expect(hidden(Object.keys(state.notifications.settings))).toEqual([])
    if (device === owner) expect(Object.keys(await t.hub.store.notificationSettings(ownerId))).toContain(channel)
    expect(state.channels.some((c: Row) => c.id === general)).toBe(true)
    const search = await device.json(`/client/search?q=${WORD}`)
    expect(search.results.map((r: { channel: Row }) => r.channel.id)).toEqual([general])
    expect((await device.json('/client/bookmarks')).bookmarks).toEqual([])
    expect((await device.json('/client/workspace')).items ?? []).toEqual([])
    expect(hidden((await device.json('/client/overview')).sessions.map((s: Row) => s.id))).toEqual([])
    // Opened by id it is all there: the thread itself, its messages, and posting in it.
    expect((await device.json(`/client/channels/${thread}`)).name).toBe('devices-fixture-7f3a91')
    expect((await device.json(`/client/channels/${channel}`)).name).toBe('devices-fixtures')
    expect((await device.json(`/client/channels/${thread}/messages`)).length ?? (await device.json(`/client/channels/${thread}/messages`)).messages.length).toBeGreaterThan(0)
  }
  const inbox = await member.json('/client/inbox')
  expect(inbox.mentions.map((m: { channel: Row }) => m.channel.id)).toEqual([general])
  const dismissed = await member.json('/client/mentions/dismiss', { method: 'POST', json: { channel_id: general } })
  expect(hidden(Object.keys(dismissed.mentions))).toEqual([])
  expect((await member.fetch('/client/mentions/dismiss', { method: 'POST', json: { channel_id: thread } })).status).toBe(404)
  // Pushes: a mention in the fixture is nobody's news; one in general still is.
  // (In a channel not pushed about yet: a second push about one chat within minutes is held anyway.)
  const other = (await owner.json(`/client/guilds/${t.config.guildId}/channels`, { method: 'POST', json: { name: 'other', type: 0 } })).id
  pushes.mockClear()
  ;(t.hub.notifications as unknown as { lastPush: Map<string, unknown> }).lastPush.clear()
  await post(owner, thread, `<@${memberId}> again in the fixture`)
  await post(owner, other, `<@${memberId}> in another channel`)
  await waitFor(() => pushes.mock.calls.length > 0)
  await new Promise((resolve) => setTimeout(resolve, 300))
  expect(pushes.mock.calls.map(([payload]) => payload.channel_id)).toEqual([other])
  pushes.mockRestore()
  expect((await member.json('/client/state')).mentions[thread]).toBeUndefined()
})

test('live events of a fixture reach only a window that has it open', async () => {
  const frames: Array<{ t: string; d: Row }> = []
  const socket = new WebSocket(`ws://127.0.0.1:${t.hub.port}/client/events`, { headers: { origin: owner.origin, cookie: owner.cookie!, 'tailscale-user-login': LOGIN } })
  socket.on('message', (raw) => frames.push(JSON.parse(String(raw))))
  await waitFor(() => frames.some((f) => f.t === 'HELLO'))
  const created = (channelId: string) => frames.filter((f) => f.t === 'MESSAGE_CREATE' && f.d.channel_id === channelId).length
  await post(member, thread, 'unseen')
  await post(member, general, 'seen')
  await waitFor(() => created(general) === 1)
  expect(created(thread)).toBe(0)
  socket.send(JSON.stringify({ op: 'focus', d: { channel_id: thread, visible: true } }))
  await new Promise((resolve) => setTimeout(resolve, 200))
  await post(member, thread, 'seen in the open fixture')
  await waitFor(() => created(thread) === 1)
  socket.close()
})

test('unmarked, it is listed again', async () => {
  expect((await mark(category, false)).status).toBe(200)
  const state = await owner.json('/client/state')
  expect(hidden([...state.channels, ...state.threads].map((c: Row) => c.id))).toEqual([category, channel, thread])
  expect(ownerId).toBeTruthy()
})
