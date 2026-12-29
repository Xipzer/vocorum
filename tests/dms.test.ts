// Direct messages: between two people who share a server, or a person and one
// machine's agent. Only the two sides see them; a machine's bot only receives
// DMs opened with its own machine.

import { afterAll, beforeAll, expect, test } from 'vitest'
import WebSocket from 'ws'
import { Client, GatewayIntentBits, Partials, type Message } from 'discord.js'
import { P } from '../src/access.ts'
import { CALL_RIGHTS, DM_RIGHTS } from '../src/dm-rights.ts'
import { LOGIN, TestDevice, pairedDevice, startTestHub, waitFor } from './helpers.ts'

const SAM_LOGIN = 'sam@example.com'
const ROBIN_LOGIN = 'robin@example.com'
let t: Awaited<ReturnType<typeof startTestHub>>
let owner: TestDevice
let sam: TestDevice
let robin: TestDevice
let samId = ''
let robinId = ''
const bots: Record<string, { client: Client; seen: Message[] }> = {}
const events: Record<string, Array<{ t: string; d: any }>> = { owner: [], sam: [], robin: [] }

async function startBot(machine: string) {
  const minted = await t.hub.store.addBot(machine)
  await t.hub.reload()
  const client = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages, GatewayIntentBits.DirectMessages, GatewayIntentBits.MessageContent], partials: [Partials.Channel], rest: { api: `${t.hub.localUrl}/api`, version: '10' } })
  const seen: Message[] = []
  client.on('messageCreate', (m) => void seen.push(m))
  const ready = new Promise<void>((resolve) => client.once('clientReady', () => resolve()))
  await client.login(`${minted.clientId}:${minted.secret}`)
  await ready
  bots[machine] = { client, seen }
}

function listen(device: TestDevice, login: string, into: Array<{ t: string; d: any }>) {
  const ws = new WebSocket(`ws://127.0.0.1:${t.hub.port}/client/events`, { headers: { origin: device.origin, cookie: device.cookie!, 'tailscale-user-login': login } })
  ws.on('message', (data) => into.push(JSON.parse(String(data))))
  return new Promise<WebSocket>((resolve) => ws.once('open', () => resolve(ws)))
}

async function person(username: string, login: string) {
  const invite = await owner.json(`/client/guilds/${t.config.guildId}/invites`, { method: 'POST', json: { username } })
  await t.hub.store.setProfile(invite.user.id, { tailscaleLogin: login })
  await t.hub.reload()
  const device = new TestDevice(t.hub, { 'tailscale-user-login': login })
  await device.pair(invite.code)
  return { device, id: invite.user.id as string }
}

beforeAll(async () => {
  t = await startTestHub()
  owner = await pairedDevice(t.hub, 'owner-laptop')
  ;({ device: sam, id: samId } = await person('sam', SAM_LOGIN))
  ;({ device: robin, id: robinId } = await person('robin', ROBIN_LOGIN))
  await startBot('desk-pc')
  await startBot('laptop')
  await listen(owner, LOGIN, events.owner!)
  await listen(sam, SAM_LOGIN, events.sam!)
  await listen(robin, ROBIN_LOGIN, events.robin!)
}, 60_000)

afterAll(async () => {
  for (const { client } of Object.values(bots)) await client.destroy()
  await t.cleanup()
})

test('two people DM each other; nobody else sees it, not even the hub owner or a bot', async () => {
  expect((await sam.fetch('/client/dms', { method: 'POST', json: { recipient_id: samId } })).status).toBe(404)
  const dm = await sam.json('/client/dms', { method: 'POST', json: { user_id: robinId } })
  expect(dm).toMatchObject({ type: 1, recipients: [{ id: robinId }] })
  // Opening again gives the same channel, from either side.
  expect((await robin.json('/client/dms', { method: 'POST', json: { recipient_id: samId } })).id).toBe(dm.id)
  expect((await robin.json('/client/state')).private_channels.map((c: { id: string }) => c.id)).toEqual([dm.id])

  const sent = await sam.json(`/client/channels/${dm.id}/messages`, { method: 'POST', json: { content: 'lunch at one?' } })
  expect((await robin.json(`/client/channels/${dm.id}/messages`)).messages.map((m: { id: string }) => m.id)).toContain(sent.id)
  await waitFor(() => events.robin!.find((e) => e.t === 'MESSAGE_CREATE' && e.d.id === sent.id))

  // The owner: no channel, no messages, no event, no search hit.
  expect((await owner.json('/client/state')).private_channels).toEqual([])
  expect((await owner.fetch(`/client/channels/${dm.id}/messages`)).status).toBe(404)
  expect((await owner.fetch(`/client/channels/${dm.id}/messages`, { method: 'POST', json: { content: 'hi' } })).status).toBe(404)
  await new Promise((r) => setTimeout(r, 200))
  expect(events.owner!.some((e) => e.d?.channel_id === dm.id || e.d?.id === dm.id)).toBe(false)
  expect((await owner.json('/client/search?q=lunch')).total).toBe(0)
  await waitFor(async () => (await sam.json('/client/search?q=lunch')).results.some((r: { message: { id: string } }) => r.message.id === sent.id))
  // No bot receives it.
  expect(Object.values(bots).some(({ seen }) => seen.some((m) => m.id === sent.id))).toBe(false)
})

test('a DM with a machine says agents work in its project channels; no bot ever gets it', async () => {
  expect((await owner.fetch('/client/dms', { method: 'POST', json: { machine: 'nowhere' } })).status).toBe(404)
  const dm = await owner.json('/client/dms', { method: 'POST', json: { machine: 'desk-pc' } })
  expect(dm).toMatchObject({ type: 1, machine: 'desk-pc', note: 'Agents on desk-pc work in its project channels.', recipients: [{ id: t.config.botUserId }] })
  // The CHANNEL_CREATE event carries the same machine and note.
  expect((await waitFor(() => events.owner!.find((e) => e.t === 'CHANNEL_CREATE' && e.d.id === dm.id))).d).toMatchObject({ type: 1, machine: 'desk-pc', note: 'Agents on desk-pc work in its project channels.' })
  const sent = await owner.fetch(`/client/channels/${dm.id}/messages`, { method: 'POST', json: { content: 'status please' } })
  expect(sent.status).toBe(409)
  expect(((await sent.json()) as { error: string }).error).toBe('Agents on desk-pc work in its project channels.')
  // Neither machine's bot may read or post there.
  await expect(bots['desk-pc']!.client.rest.post(`/channels/${dm.id}/messages`, { body: { content: 'hello' } })).rejects.toThrow()
  await expect(bots['laptop']!.client.rest.get(`/channels/${dm.id}/messages`)).rejects.toThrow()
  expect((await sam.fetch(`/client/channels/${dm.id}/messages`)).status).toBe(404)
})

test('a direct message notifies the other person like a mention', async () => {
  const pushed: Array<{ userId?: string; title: string; kind: string }> = []
  const original = t.hub.notifications.pushAll.bind(t.hub.notifications)
  t.hub.notifications.pushAll = async (payload, only) => {
    pushed.push({ userId: only.userId, title: payload.title, kind: payload.kind })
    return original(payload, only)
  }
  // Nobody has a window in front, so the notification goes out.
  for (const list of Object.values(events)) list.length = 0
  const dm = await robin.json('/client/dms', { method: 'POST', json: { recipient_id: samId } })
  await new Promise((r) => setTimeout(r, 3100))
  const sockets = t.hub.events.connections()
  for (const c of sockets) c.visible = false
  await robin.json(`/client/channels/${dm.id}/messages`, { method: 'POST', json: { content: 'running late' } })
  await new Promise((r) => setTimeout(r, 300))
  await t.hub.notifications.flush()
  expect(pushed.filter((p) => p.userId === samId)).toEqual([{ userId: samId, title: 'robin', kind: 'mention' }])
  expect(pushed.some((p) => p.userId === t.config.ownerUserId)).toBe(false)
  t.hub.notifications.pushAll = original
})

// What went out as a push while `run` ran, with nobody's window in front.
async function pushes(run: () => Promise<unknown>) {
  const pushed: Array<{ userId?: string; kind: string; channel: string }> = []
  const original = t.hub.notifications.pushAll.bind(t.hub.notifications)
  t.hub.notifications.pushAll = async (payload, only) => {
    pushed.push({ userId: only.userId, kind: payload.kind, channel: payload.channel_id ?? '' })
    return original(payload, only)
  }
  for (const c of t.hub.events.connections()) c.visible = false
  await run()
  await new Promise((r) => setTimeout(r, 300))
  await t.hub.notifications.flush()
  t.hub.notifications.pushAll = original
  return pushed
}

test('@everyone and @here typed in the app mention everyone who reads the channel, when the sender may', async () => {
  const guild = t.config.guildId
  const post = async (device: TestDevice, channel: string, content: string) => device.json(`/client/channels/${channel}/messages`, { method: 'POST', json: { content } })
  const open = await owner.json(`/client/guilds/${guild}/channels`, { method: 'POST', json: { name: 'all-hands' } })
  const closed = await owner.json(`/client/guilds/${guild}/channels`, { method: 'POST', json: { name: 'no-pings', permission_overwrites: [{ id: guild, type: 0, allow: '0', deny: String(P.MENTION_EVERYONE) }] } })
  await owner.json('/client/notifications/' + guild, { method: 'PUT', json: { level: 'mentions' } })
  await robin.json('/client/notifications/' + guild, { method: 'PUT', json: { level: 'mentions' } })

  let loud: { id: string; mention_everyone: boolean } | undefined
  const pushed = await pushes(async () => void (loud = await post(sam, open.id, '@everyone lunch is here')))
  expect(loud!.mention_everyone).toBe(true)
  expect(pushed.filter((p) => p.channel === open.id).map((p) => [p.userId, p.kind]).sort()).toEqual([[t.config.ownerUserId, 'mention'], [robinId, 'mention']].sort())
  // It is in their inbox and on the channel's badge; the sender gets neither.
  expect((await robin.json('/client/inbox')).mentions.map((m: { message: { id: string } }) => m.message.id)).toContain(loud!.id)
  expect((await robin.json('/client/state')).mentions[open.id]).toBe(1)
  expect((await sam.json('/client/state')).mentions[open.id] ?? 0).toBe(0)

  // Inside code it is text.
  expect((await post(sam, open.id, 'type `@everyone` to ping, or\n```\n@here\n```')).mention_everyone).toBe(false)
  expect((await post(sam, open.id, 'mail me at sam@everyone.example')).mention_everyone).toBe(false)
  // Without the permission the words stay words: no mention, no push at the mentions level.
  let plain: { id: string; mention_everyone: boolean } | undefined
  const quiet = await pushes(async () => void (plain = await post(sam, closed.id, '@here anyone around?')))
  expect(plain!.mention_everyone).toBe(false)
  expect(quiet.filter((p) => p.channel === closed.id)).toEqual([])
  expect((await robin.json('/client/state')).mentions[closed.id] ?? 0).toBe(0)
  // The owner may there; an edit that takes the word out takes the mention with it.
  const mine = await post(owner, closed.id, '@here standup')
  expect(mine.mention_everyone).toBe(true)
  expect((await robin.json('/client/state')).mentions[closed.id]).toBe(1)
  const edited = await owner.json(`/client/channels/${closed.id}/messages/${mine.id}`, { method: 'PATCH', json: { content: 'standup moved' } })
  expect(edited.mention_everyone).toBe(false)
  await waitFor(async () => ((await robin.json('/client/state')).mentions[closed.id] ?? 0) === 0 || undefined)
})

test('a muted direct message does not notify', async () => {
  const dm = await owner.json('/client/dms', { method: 'POST', json: { recipient_id: samId } })
  const send = () => owner.json(`/client/channels/${dm.id}/messages`, { method: 'POST', json: { content: 'ping' } })
  await sam.json('/client/notifications/' + dm.id, { method: 'PUT', json: { muted_until: Date.now() + 3_600_000 } })
  expect((await pushes(send)).filter((p) => p.userId === samId)).toEqual([])
  await sam.json('/client/notifications/' + dm.id, { method: 'PUT', json: { muted_until: null } })
  expect((await pushes(send)).filter((p) => p.userId === samId)).toEqual([{ userId: samId, kind: 'mention', channel: dm.id }])
})

// The Messages list on a phone shows each DM's newest message under the name, as Discord's iPhone
// list does (DM-001): the hub gives it with the channel, the newest still there (a deleted one gives
// way to the one before), cut to a line's worth, and only to the two sides.
test('a DM carries its newest message for the list: who, what, how many files', async () => {
  const dm = await sam.json('/client/dms', { method: 'POST', json: { user_id: robinId } })
  const first = await sam.json(`/client/channels/${dm.id}/messages`, { method: 'POST', json: { content: `**The latch** is ordered ${'x'.repeat(400)}` } })
  const last = await robin.json(`/client/channels/${dm.id}/messages`, { method: 'POST', json: { content: 'Thanks, I will fit it Monday.' } })
  const shown = async (device: TestDevice) => ((await device.json('/client/state')).private_channels as Array<{ id: string; last_message?: unknown }>).find((c) => c.id === dm.id)?.last_message
  expect(await shown(sam)).toEqual({ id: last.id, author_id: robinId, content: 'Thanks, I will fit it Monday.', attachments: 0 })
  expect((await sam.json('/client/dms')).channels.find((c: { id: string }) => c.id === dm.id).last_message.id).toBe(last.id)
  expect((await robin.fetch(`/client/channels/${dm.id}/messages/${last.id}`, { method: 'DELETE' })).status).toBe(204)
  const before = (await shown(robin)) as { id: string; author_id: string; content: string }
  expect(before).toMatchObject({ id: first.id, author_id: samId, attachments: 0 })
  expect(before.content.startsWith('**The latch** is ordered x')).toBe(true)
  expect(before.content.length).toBe(200)
  expect((await owner.json('/client/state')).private_channels.find((c: { id: string }) => c.id === dm.id)).toBeUndefined()
})

// batch450 D3: the line's words are cut between tokens, never through a mention. D2/D5: a deletion
// carries the DM's new last message to both sides, so no app re-reads the list (or races it).
test('a DM line is cut between tokens, and a deletion carries the new last message', async () => {
  const dm = await sam.json('/client/dms', { method: 'POST', json: { user_id: robinId } })
  const cut = await sam.json(`/client/channels/${dm.id}/messages`, { method: 'POST', json: { content: `${'x'.repeat(190)} <@${robinId}> after` } })
  const last = await robin.json(`/client/channels/${dm.id}/messages`, { method: 'POST', json: { content: 'Noted.' } })
  for (const who of ['sam', 'robin'] as const) events[who]!.length = 0
  expect((await robin.fetch(`/client/channels/${dm.id}/messages/${last.id}`, { method: 'DELETE' })).status).toBe(204)
  for (const who of ['sam', 'robin'] as const) {
    const gone = await waitFor(() => events[who]!.find((e) => e.t === 'MESSAGE_DELETE' && e.d.id === last.id))
    expect(gone.d.last_message).toEqual({ id: cut.id, author_id: samId, content: `${'x'.repeat(190)} `, attachments: 0 })
  }
  expect(events.owner!.some((e) => e.t === 'MESSAGE_DELETE' && e.d.id === last.id)).toBe(false)
  expect((await sam.fetch(`/client/channels/${dm.id}/messages/${cut.id}`, { method: 'DELETE' })).status).toBe(204)
  const empty = await waitFor(() => events.sam!.find((e) => e.t === 'MESSAGE_DELETE' && e.d.id === cut.id))
  // What the list says now (this DM keeps the earlier test's messages).
  expect(empty.d.last_message).toEqual((await sam.json('/client/dms')).channels.find((c: { id: string }) => c.id === dm.id).last_message)
  expect(empty.d.last_message.id).not.toBe(cut.id)
})

test('either of the two pins and unpins a message of either; neither deletes the other\u2019s words', async () => {
  expect(DM_RIGHTS).toBe(P.VIEW_CHANNEL | P.SEND_MESSAGES | P.READ_MESSAGE_HISTORY | P.ATTACH_FILES | P.ADD_REACTIONS | P.USE_APPLICATION_COMMANDS | P.PIN_MESSAGES)
  expect(CALL_RIGHTS).toBe(P.CONNECT | P.SPEAK)
  const dm = await sam.json('/client/dms', { method: 'POST', json: { user_id: robinId } }), at = `/client/channels/${dm.id}`
  const mine = await sam.json(`${at}/messages`, { method: 'POST', json: { content: 'the door code' } })
  for (const who of [sam, robin]) {
    expect((await who.fetch(`${at}/pins/${mine.id}`, { method: 'PUT' })).status).toBe(204)
    expect(JSON.stringify(await robin.json(`${at}/pins`))).toContain('the door code')
    expect((await who.fetch(`${at}/pins/${mine.id}`, { method: 'DELETE' })).status).toBe(204)
  }
  expect((await owner.fetch(`${at}/pins/${mine.id}`, { method: 'PUT' })).status).toBe(404)
  expect((await robin.fetch(`${at}/messages/${mine.id}`, { method: 'DELETE' })).status).toBe(403)
})

test('a direct chat once set to Nothing stays quiet as one that is muted, which its bell can end; a channel keeps its level', async () => {
  const dm = await sam.json('/client/dms', { method: 'POST', json: { user_id: robinId } }), { store } = t.hub
  for (const id of [dm.id, '77']) await store.setNotificationSetting(samId, id, { level: 'nothing', muted_until: null })
  await t.hub.dms.start()
  const now = await store.notificationSettings(samId)
  expect(now[dm.id]).toEqual({ level: null, muted_until: expect.any(Number) })
  expect(now[dm.id]!.muted_until).toBeGreaterThan(Date.now() + 366 * 24 * 3600_000)
  expect(now['77']).toEqual({ level: 'nothing', muted_until: null })
  await store.setNotificationSetting(samId, dm.id, { level: null, muted_until: null })
})
