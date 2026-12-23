// A call in a direct message (friends-app-contract, dm-call-v1): the room of a voice channel for its
// two people, with ringing, one line in the chat and an alert. Nobody else learns of it.
import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from 'vitest'
import WebSocket from 'ws'
import { Client, GatewayIntentBits } from 'discord.js'
import { RING_MS } from '../src/dm-calls.ts'
import { Hub } from '../src/hub.ts'
import type { PushPayload } from '../src/notifications.ts'
import { memberDevice, pairedDevice, startTestHub, TestDevice, waitFor } from './helpers.ts'

type Event = { t: string; d: any }
type Person = { id: string; device: TestDevice; events: Event[]; window: WebSocket }

let t: Awaited<ReturnType<typeof startTestHub>>
let owner: Person
let sam: Person
let robin: Person
let bot: Client
const raw: Event[] = []
let dm = ''
let alerts: Array<PushPayload & { to?: string }> = []
const rooms: WebSocket[] = []

const headers = (device: TestDevice) => ({ origin: device.origin, cookie: device.cookie!, 'tailscale-user-login': device.tailscaleLogin })

async function person(id: string, device: TestDevice): Promise<Person> {
  const events: Event[] = []
  const window = new WebSocket(`ws://127.0.0.1:${t.hub.port}/client/events`, { headers: headers(device) })
  window.on('message', (data) => events.push(JSON.parse(String(data))))
  await new Promise((resolve) => window.once('open', resolve))
  return { id, device, events, window }
}

async function join(device: TestDevice, channel = dm) {
  const ws = new WebSocket(`ws://127.0.0.1:${t.hub.port}/client/voice?channel=${channel}`, { headers: headers(device) })
  const heard: Buffer[] = []
  ws.on('message', (data, binary) => { if (binary) heard.push(data as Buffer) })
  const closed = new Promise<number>((resolve) => ws.once('close', resolve))
  await new Promise<void>((resolve, reject) => {
    ws.once('open', () => resolve())
    ws.once('unexpected-response', (_req, res) => reject(new Error(String(res.statusCode))))
    ws.once('error', reject)
  })
  rooms.push(ws)
  return { ws, heard, closed }
}

const state = (p: Person) => p.device.json('/client/state')
const calls = (p: Person) => p.events.filter((e) => e.t === 'DM_CALL').map((e) => e.d)
const call = (p: Person) => calls(p).at(-1)
const told = (p: Person, want: (call: any) => unknown) => waitFor(() => (call(p) && want(call(p)) ? call(p) : undefined))
const over = (p: Person) => told(p, (c) => c.people.length === 0)
const post = (p: Person, what: string, channel = dm) => p.device.fetch(`/client/channels/${channel}/call/${what}`, { method: 'POST' })
const lines = async (p = sam) => (await p.device.json(`/client/channels/${dm}/messages`)).messages.filter((m: any) => m.type === 3)
const show = async (p: Person, visible: boolean) => {
  p.window.send(JSON.stringify({ op: 'focus', d: { channel_id: null, visible } }))
  await waitFor(() => t.hub.presence.visibleDevices(p.id).size === (visible ? 1 : 0))
}
const settle = async () => {
  await new Promise((resolve) => setTimeout(resolve, 150))
  await t.hub.events.flush()
  await t.hub.notifications.flush()
}
const alerted = (p: Person) => alerts.filter((a) => a.to === p.id).map((a) => [a.kind, a.title])

beforeAll(async () => {
  t = await startTestHub({ extensions: [] })
  const desk = await pairedDevice(t.hub, 'desk')
  const [s, r] = [await memberDevice(t.hub, 'sam'), await memberDevice(t.hub, 'robin')]
  owner = await person(t.config.ownerUserId, desk)
  sam = await person(s.userId, s.device)
  robin = await person(r.userId, r.device)
  const minted = await t.hub.store.addBot('desk-pc')
  await t.hub.reload()
  bot = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildVoiceStates, GatewayIntentBits.GuildMessages, GatewayIntentBits.DirectMessages], rest: { api: `${t.hub.localUrl}/api`, version: '10' } })
  bot.on('raw', (packet) => raw.push(packet as Event))
  const ready = new Promise<void>((resolve) => bot.once('clientReady', () => resolve()))
  await bot.login(`${minted.clientId}:${minted.secret}`)
  await ready
  // What is handed over for a person, after every check of who may have it.
  const handoff = (t.hub.notifications as any).handoff.bind(t.hub.notifications)
  ;(t.hub.notifications as any).handoff = (payload: PushPayload, only: { userId?: string }, ...rest: unknown[]) => {
    alerts.push({ ...payload, to: only.userId })
    return handoff(payload, only, ...rest)
  }
}, 60_000)

beforeEach(async () => {
  // A direct message of its own for each test.
  await t.hub.store.db.execute('DELETE FROM dm_channels')
  await t.hub.dms.start()
  dm = (await sam.device.json('/client/dms', { method: 'POST', json: { recipient_id: robin.id } })).id
  for (const p of [owner, sam, robin]) await show(p, true)
  await settle()
  for (const p of [owner, sam, robin]) p.events.length = 0
  alerts = []
  raw.length = 0
})

afterEach(async () => {
  for (const ws of rooms.splice(0)) ws.terminate()
  await waitFor(() => t.hub.dmCalls.for(sam.id).length === 0)
  t.hub.dmCalls.ringMs = RING_MS
  t.hub.dmCalls.ringAgainMs = 10_000
  await t.hub.presence.choose(robin.id, { status: 'online' })
  await settle()
})

afterAll(async () => {
  await bot?.destroy()
  await t?.cleanup()
})

test('the state says that the hub has it', async () => {
  const s = await state(sam)
  expect(s.features).toContain('dm-call-v1')
  expect(s.dm_calls).toEqual([])
})

test('joining an empty one rings the other, joining a ringing one answers, and they hear each other', async () => {
  const before = Date.now()
  const a = await join(sam.device)
  const ringing = await told(robin, (c) => c.ringing.length)
  expect(ringing).toEqual({ channel_id: dm, by: sam.id, since: expect.any(Number), ringing: [robin.id], until: expect.any(Number), people: [{ user_id: sam.id, self_mute: false, self_deaf: false }] })
  expect(RING_MS).toBe(45_000)
  expect(ringing.until - before).toBeGreaterThanOrEqual(45_000)
  expect(ringing.until - before).toBeLessThan(50_000)
  expect((await state(robin)).dm_calls).toEqual([ringing])
  expect((await state(sam)).dm_calls).toEqual([ringing])

  const b = await join(robin.device)
  const answered = await told(sam, (c) => c.people.length === 2)
  expect(answered).toMatchObject({ by: sam.id, since: ringing.since, ringing: [], until: null })
  b.ws.send(Buffer.concat([Buffer.from([0]), Buffer.from('an opus frame')]))
  await waitFor(() => a.heard.length)
  expect(a.heard[0]!.subarray(1 + a.heard[0]![0]!).toString()).toBe('an opus frame')
  a.ws.send(JSON.stringify({ op: 'state', self_mute: true, self_deaf: false }))
  await told(robin, (c) => c.people.find((p: any) => p.user_id === sam.id)?.self_mute)

  // One leaves: it goes on. The last leaves: it is over.
  a.ws.close()
  expect((await told(robin, (c) => c.people.length === 1)).people[0].user_id).toBe(robin.id)
  b.ws.close()
  expect(await over(sam)).toMatchObject({ channel_id: dm, ringing: [], until: null, people: [] })
  expect((await state(sam)).dm_calls).toEqual([])
})

test('refused as a message is: a third person, an agent, someone no server is shared with any more', async () => {
  await expect(join(owner.device)).rejects.toThrow('404')
  expect((await post(owner, 'decline')).status).toBe(404)
  expect((await post(owner, 'ring')).status).toBe(404)
  const machine = (await owner.device.json('/client/dms', { method: 'POST', json: { machine: 'desk-pc' } })).id
  await expect(join(owner.device, machine)).rejects.toThrow('409')
  expect(t.hub.dmCalls.for(owner.id)).toEqual([])

  const guest = await memberDevice(t.hub, 'guest')
  const theirs = (await sam.device.json('/client/dms', { method: 'POST', json: { recipient_id: guest.userId } })).id
  const a = await join(sam.device, theirs)
  const b = await join(guest.device, theirs)
  await t.hub.twin.removeGuildMember({ guildId: t.config.guildId, userId: guest.userId })
  expect(await a.closed).toBe(4003)
  expect(await b.closed).toBe(4003)
  expect(t.hub.dmCalls.for(sam.id)).toEqual([])
  await expect(join(sam.device, theirs)).rejects.toThrow('403')
})

test('declined: the ringing ends, the caller stays and may ring again, once in ten seconds', async () => {
  expect((await post(sam, 'ring')).status).toBe(403)
  await join(sam.device)
  await told(robin, (c) => c.ringing.length)
  expect((await post(sam, 'ring')).status).toBe(429)
  // The caller has nothing to decline.
  expect((await post(sam, 'decline')).status).toBe(204)
  expect(t.hub.dmCalls.rings(dm, robin.id)).toBe(true)
  expect((await post(robin, 'decline')).status).toBe(204)
  expect(await told(sam, (c) => !c.ringing.length)).toMatchObject({ until: null, people: [{ user_id: sam.id }] })
  expect((await post(sam, 'ring')).status).toBe(429)
  expect((await post(robin, 'ring')).status).toBe(403)

  t.hub.dmCalls.ringAgainMs = 0
  expect((await post(sam, 'ring')).status).toBe(204)
  await told(robin, (c) => c.ringing.includes(robin.id))
  await post(robin, 'decline')
  await told(robin, (c) => !c.ringing.length)
})

test('it stops ringing by itself, and the caller is still there', async () => {
  t.hub.dmCalls.ringMs = 200
  await join(sam.device)
  await told(robin, (c) => c.ringing.length)
  expect(await told(robin, (c) => !c.ringing.length)).toMatchObject({ until: null, people: [{ user_id: sam.id }] })
})

test('one line per call: it starts open, names who came, and says when it ended', async () => {
  const a = await join(sam.device)
  await told(robin, (c) => c.ringing.length)
  const created = await waitFor(() => robin.events.find((e) => e.t === 'MESSAGE_CREATE'))
  expect(created.d).toMatchObject({ channel_id: dm, type: 3, author: { id: sam.id }, call: { participants: [sam.id], ended_timestamp: null } })
  const b = await join(robin.device)
  await waitFor(async () => (await lines())[0]?.call.participants.length === 2)
  b.ws.close()
  await told(sam, (c) => c.people.length === 1)
  // Back again is the same call.
  const again = await join(robin.device)
  a.ws.close()
  again.ws.close()
  await over(sam)
  const ended = await waitFor(() => robin.events.find((e) => e.t === 'MESSAGE_UPDATE' && e.d.call?.ended_timestamp))
  expect(ended.d).toMatchObject({ id: created.d.id, type: 3, edited_timestamp: null, call: { participants: [sam.id, robin.id] } })
  const [line, ...more] = await lines(robin)
  expect(more).toEqual([])
  expect(line).toMatchObject({ id: created.d.id, call: { participants: [sam.id, robin.id], ended_timestamp: ended.d.call.ended_timestamp } })
  expect(Date.parse(line.call.ended_timestamp)).toBeGreaterThanOrEqual(Date.parse(line.timestamp))
  // Between two who talked nothing was missed.
  await settle()
  expect(alerts.filter((a) => /Missed/.test(a.title))).toEqual([])
})

test('no window of his in front: one alert, which no longer stands once it is over, then the missed call', async () => {
  await show(robin, false)
  const a = await join(sam.device)
  await waitFor(() => alerted(robin).length)
  await settle()
  const [line] = await lines()
  expect(alerted(robin)).toEqual([['call', 'sam is calling']])
  expect(alerts[0]).toMatchObject({ channel_id: dm, message_id: line.id, guild_id: null, tag: dm })
  const owed = { id: 'x', key: 'k', userId: robin.id, kind: 'call' as const, channelId: dm, about: line.id, at: Date.now() }
  expect(await t.hub.notifications.again(owed)).toMatchObject({ kind: 'call', title: 'sam is calling' })
  a.ws.close()
  await over(robin)
  await waitFor(() => alerted(robin).length === 2)
  expect(alerted(robin)[1]).toEqual(['mention', 'Missed call from sam'])
  expect(alerts[1]).toMatchObject({ message_id: line.id })
  expect(await t.hub.notifications.again(owed)).toBeNull()
  expect(await t.hub.notifications.again({ ...owed, kind: 'mention' })).toMatchObject({ title: 'Missed call from sam' })
  await settle()
  expect(alerts.filter((x) => x.to !== robin.id)).toEqual([])
  expect(alerts).toHaveLength(2)
})

test('an app that was asleep is owed the call while it rings, and then only the missed one', async () => {
  const phone = (await t.hub.store.createDevice('phone', robin.id, 'app')).id
  const owed = async () => (await t.hub.store.db.execute({ sql: 'SELECT kind, about FROM owed_alerts WHERE device_id = ?', args: [phone] })).rows.map((r) => String(r['kind']))
  await show(robin, false)
  const a = await join(sam.device)
  await waitFor(async () => (await owed()).length)
  expect(await owed()).toEqual(['call'])
  a.ws.close()
  await waitFor(async () => (await owed())[0] === 'mention')
  expect(await owed()).toEqual(['mention'])
  await t.hub.store.revokeDevice(phone)
})

test('answered or declined: the alert stands no longer and nothing was missed; with a window in front there is none', async () => {
  const stands = async (about: string) => t.hub.notifications.again({ id: 'x', key: 'k', userId: robin.id, kind: 'call', channelId: dm, about, at: Date.now() })
  // In front: the window itself shows it.
  const seen = await join(sam.device)
  await told(robin, (c) => c.ringing.length)
  await settle()
  expect(alerts).toEqual([])
  await post(robin, 'decline')
  expect(await stands((await lines())[0].id)).toBeNull()
  seen.ws.close()
  await over(robin)
  await settle()
  expect(alerts).toEqual([])

  await show(robin, false)
  const a = await join(sam.device)
  await waitFor(() => alerted(robin).length)
  const b = await join(robin.device)
  await told(robin, (c) => c.people.length === 2)
  expect(await stands((await lines())[0].id)).toBeNull()
  a.ws.close()
  b.ws.close()
  await over(robin)
  await settle()
  expect(alerted(robin)).toEqual([['call', 'sam is calling']])
})

test('Do Not Disturb: it does not ring, and leaves only the line; chosen while it rings, it stops', async () => {
  await show(robin, false)
  await t.hub.presence.choose(robin.id, { status: 'dnd' })
  const a = await join(sam.device)
  expect(await told(robin, (c) => c.people.length === 1)).toMatchObject({ ringing: [], until: null })
  a.ws.close()
  await over(robin)
  await settle()
  expect(calls(robin).some((c) => c.ringing.length || c.until)).toBe(false)
  expect(alerts).toEqual([])
  expect(await lines(robin)).toMatchObject([{ call: { participants: [sam.id], ended_timestamp: expect.any(String) } }])

  await t.hub.presence.choose(robin.id, { status: 'online' })
  await join(sam.device)
  await told(robin, (c) => c.ringing.length)
  await settle()
  sam.events.length = 0
  await t.hub.presence.choose(robin.id, { status: 'dnd' })
  expect(await told(robin, (c) => !c.ringing.length)).toMatchObject({ until: null, people: [{ user_id: sam.id }] })
  expect((await state(robin)).dm_calls).toMatchObject([{ ringing: [], until: null }])
  // The caller hears nothing of that, and for him it rings on.
  await settle()
  expect(calls(sam)).toEqual([])
  expect((await state(sam)).dm_calls).toMatchObject([{ ringing: [robin.id], until: expect.any(Number) }])
})

test('the caller cannot tell Do Not Disturb from nobody answering', async () => {
  // All the caller can see of a call that rings out, is rung again, declined, and left.
  const seen = async (status: 'online' | 'dnd') => {
    await t.hub.presence.choose(robin.id, { status })
    await settle()
    sam.events.length = 0
    robin.events.length = 0
    t.hub.dmCalls.ringMs = 600
    t.hub.dmCalls.ringAgainMs = 900
    const answers: unknown[] = []
    // Times as steps of 300 ms from the start: the ringing ends at the same moment.
    const plain = ({ since, until, ...c }: any) => ({ ...c, rings_for: until && Math.round((until - since) / 300) })
    const reload = async () => answers.push((await state(sam)).dm_calls.map(plain))
    const at: number[] = []
    sam.window.on('message', (data) => { if (JSON.parse(String(data)).t === 'DM_CALL') at.push(performance.now()) })
    const a = await join(sam.device)
    await told(sam, (c) => c.ringing.length)
    await reload()
    answers.push((await post(sam, 'ring')).status, (await post(sam, 'decline')).status)
    await told(sam, (c) => !c.ringing.length)
    await reload()
    answers.push((await post(sam, 'ring')).status)
    await waitFor(() => performance.now() - at[0]! > 950)
    answers.push((await post(sam, 'ring')).status)
    await told(sam, (c) => c.ringing.length)
    answers.push((await state(sam)).dm_calls.map((c: any) => [c.ringing, typeof c.until]))
    await told(sam, (c) => !c.ringing.length)
    a.ws.close()
    await over(sam)
    await settle()
    await reload()
    expect(at[1]! - at[0]!).toBeGreaterThan(500)
    expect(at[1]! - at[0]!).toBeLessThan(1_500)
    // The hub looks at its machines every ten seconds, call or no call.
    const events = sam.events.filter((e) => !['HOME_AGENT', 'MACHINES_UPDATE'].includes(e.t)).map(({ t: type, d }) => type === 'DM_CALL' ? [type, d.by, d.ringing, typeof d.until, d.people] : [type, d.type, d.author?.id, d.call?.participants, typeof d.call?.ended_timestamp])
    return { answers, calls: events.filter(([type]) => type === 'DM_CALL'), rest: events.filter(([type]) => type !== 'DM_CALL') }
  }
  const unanswered = await seen('online')
  expect(calls(robin).some((c) => c.ringing.length)).toBe(true)
  expect(unanswered.answers.slice(1, 3)).toEqual([429, 204])
  expect(unanswered.calls).toHaveLength(5)
  const disturbed = await seen('dnd')
  expect(calls(robin).some((c) => c.ringing.length || c.until)).toBe(false)
  expect(disturbed).toEqual(unanswered)
})

test("the Messages list's line of a call has its type and the call, another message's has neither", async () => {
  const last = async (p: Person) => (await state(p)).private_channels.find((c: any) => c.id === dm).last_message
  const a = await join(sam.device)
  const [open] = await waitFor(async () => { const all = await lines(); return all.length ? all : undefined })
  expect(await last(robin)).toEqual({ id: open.id, author_id: sam.id, content: '', attachments: 0, type: 3, call: { participants: [sam.id], ended_timestamp: null } })
  a.ws.close()
  await waitFor(async () => (await lines())[0].call.ended_timestamp)
  expect(await last(robin)).toMatchObject({ type: 3, call: (await lines())[0].call })
  const words = await sam.device.json(`/client/channels/${dm}/messages`, { method: 'POST', json: { content: 'never mind' } })
  expect(await last(robin)).toEqual({ id: words.id, author_id: sam.id, content: 'never mind', attachments: 0 })
})

test('nobody else learns of it: no event, no state, no voice state, no bot, no log line', async () => {
  const log = vi.spyOn(console, 'log').mockImplementation(() => {})
  process.env['VOCORUM_DEBUG'] = '1'
  try {
    const a = await join(sam.device)
    const b = await join(robin.device)
    await told(sam, (c) => c.people.length === 2)
    a.ws.send(Buffer.concat([Buffer.from([0]), Buffer.from('an opus frame')]))
    await waitFor(() => b.heard.length)
    const theirs = await state(owner)
    expect(theirs.dm_calls).toEqual([])
    expect(theirs.voice_states).toEqual([])
    expect(JSON.stringify(theirs)).not.toContain(dm)
    expect((await state(sam)).voice_states).toEqual([])
    expect(t.hub.twin.voiceStates()).toEqual([])
    // A bot that names the channel is not let in.
    bot.ws.shards.first()!.send({ op: 4, d: { guild_id: t.config.guildId, channel_id: dm, self_mute: false, self_deaf: false } })
    await settle()
    expect(t.hub.twin.voiceStates()).toEqual([])
    a.ws.close()
    b.ws.close()
    await over(sam)
    await settle()
    expect(owner.events.filter((e) => JSON.stringify(e).includes(dm) || /VOICE|DM_CALL|MESSAGE/.test(e.t))).toEqual([])
    expect(raw.filter((e) => JSON.stringify(e).includes(dm) || /VOICE|MESSAGE/.test(e.t))).toEqual([])
    expect(log.mock.calls.map((c) => String(c[0])).filter((line) => line.startsWith('[voice]'))).toEqual([])
  } finally {
    delete process.env['VOCORUM_DEBUG']
    log.mockRestore()
  }
})

test('one call per person: from a voice channel into a call he is shown in the channel no longer, and back', async () => {
  const lounge = (await owner.device.json(`/client/guilds/${t.config.guildId}/channels`, { method: 'POST', json: { name: 'Lounge', type: 2 } })).id
  const first = await join(sam.device, lounge)
  await waitFor(() => t.hub.twin.voiceStates().length === 1)
  await join(sam.device)
  expect(await first.closed).toBe(4000)
  await waitFor(() => t.hub.twin.voiceStates().length === 0)
  await told(robin, (c) => c.ringing.length)
  await join(sam.device, lounge)
  await over(robin)
  await waitFor(() => t.hub.twin.voiceStates().length === 1)
  rooms.at(-1)!.close()
  await waitFor(() => t.hub.twin.voiceStates().length === 0)
})

test('the same person from another device: the call goes on, with no second line and no second ring', async () => {
  await join(sam.device)
  await told(robin, (c) => c.ringing.length)
  const since = call(robin).since
  await join(sam.device)
  await settle()
  expect(call(robin)).toMatchObject({ since, ringing: [robin.id], people: [{ user_id: sam.id }] })
  expect(calls(robin).every((c) => c.people.length === 1)).toBe(true)
  expect(await lines()).toHaveLength(1)
})

test('a device signed out during a call leaves it', async () => {
  const code = await t.hub.store.createPairing('second', { userId: sam.id })
  const second = new TestDevice(t.hub, { 'tailscale-user-login': sam.device.tailscaleLogin })
  const { device } = await second.pair(code)
  const a = await join(second)
  await told(robin, (c) => c.ringing.length)
  await t.hub.store.revokeDevice(device.id)
  t.hub.disconnectDevice(device.id)
  expect(await a.closed).toBe(4001)
  await over(robin)
  await waitFor(async () => (await lines())[0]?.call.ended_timestamp)
})

test('a line deleted during the call stays deleted, and nobody is told of a missed one', async () => {
  await show(robin, false)
  const a = await join(sam.device)
  const [line] = await waitFor(async () => { const all = await lines(); return all.length ? all : undefined })
  await sam.device.fetch(`/client/channels/${dm}/messages/${line.id}`, { method: 'DELETE' })
  a.ws.close()
  await over(robin)
  await settle()
  expect(await lines()).toEqual([])
  expect(alerted(robin).filter(([kind]) => kind !== 'call')).toEqual([])
})

// Last: they stop the hub.
test('a hub that stops ends its calls at once; what a killed one left open is ended at the next start', async () => {
  await join(sam.device)
  await told(robin, (c) => c.ringing.length)
  const [line] = await lines()
  const killed = await t.hub.twin.simulateUserMessage({ channelId: dm, userId: sam.id, content: '', type: 3, extra: { call: { participants: [sam.id, robin.id], ended_timestamp: null } } })
  const started = performance.now()
  await t.hub.stop()
  expect(performance.now() - started).toBeLessThan(8_000)
  const { hub } = t
  t.hub = new Hub({ ...hub.options, port: 0 })
  await t.hub.start()
  const row = async (id: string) => JSON.parse((await t.hub.twin.prisma.message.findUniqueOrThrow({ where: { id } })).extra!).call
  expect(await row(line.id)).toEqual({ participants: [sam.id], ended_timestamp: expect.any(String) })
  expect(await row(killed.id)).toEqual({ participants: [sam.id, robin.id], ended_timestamp: expect.any(String) })
  expect(Date.parse((await row(line.id)).ended_timestamp)).toBeLessThan(Date.parse((await row(killed.id)).ended_timestamp))
  expect(t.hub.dmCalls.for(sam.id)).toEqual([])
}, 30_000)
