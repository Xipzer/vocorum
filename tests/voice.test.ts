// Voice channels: people join over /client/voice, hear each other and bots,
// and bots in the twin's voice server hear people. Opus frames are relayed as
// they arrive; PCM from browsers without an encoder is encoded by the hub.

import fs from 'node:fs'
import path from 'node:path'
import tls from 'node:tls'
import type { Socket as NetSocket } from 'node:net'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import WebSocket from 'ws'
import { Client, GatewayIntentBits } from 'discord.js'
import { EndBehaviorType, StreamType, VoiceConnectionStatus, createAudioPlayer, createAudioResource, entersState, joinVoiceChannel } from '../vendor/discord-digital-twin/node_modules/@discordjs/voice/dist/index.js'
// @ts-ignore prism-media ships no types
import prism from '../vendor/discord-digital-twin/node_modules/prism-media/src/index.js'
import OpusScript from 'opusscript'
import { P } from '../src/access.ts'
import { LOGIN, TestDevice, pairedDevice, startTestHub, waitFor } from './helpers.ts'

const FIXTURE = path.resolve(import.meta.dirname, '../vendor/discord-digital-twin/tests/fixtures/voice-hello.ogg')

let t: Awaited<ReturnType<typeof startTestHub>>
let owner: TestDevice
let sam: TestDevice
let samId = ''
let robin: TestDevice
let robinId = ''
let room = ''
let packets: Buffer[] = []

type Socket = { ws: WebSocket; text: any[]; audio: Array<{ userId: string; opus: Buffer }>; closed: Promise<number> }

async function join(device: TestDevice, channel: string, login?: string): Promise<Socket> {
  const ws = new WebSocket(`ws://127.0.0.1:${t.hub.port}/client/voice?channel=${channel}`, { headers: { origin: device.origin, cookie: device.cookie!, ...(login && { 'tailscale-user-login': login }), ...(!login && { 'tailscale-user-login': LOGIN }) } })
  const s: Socket = { ws, text: [], audio: [], closed: new Promise((r) => ws.once('close', (code) => r(code))) }
  ws.on('message', (data, binary) => {
    if (!binary) return void s.text.push(JSON.parse(String(data)))
    const b = data as Buffer
    s.audio.push({ userId: b.subarray(1, 1 + b[0]!).toString('ascii'), opus: b.subarray(1 + b[0]!) })
  })
  await new Promise<void>((resolve, reject) => {
    ws.once('open', () => resolve())
    ws.once('unexpected-response', (_req, res) => reject(new Error(String(res.statusCode))))
    ws.once('error', reject)
  })
  return s
}

const opusFrame = (opus: Buffer) => Buffer.concat([Buffer.from([0]), opus])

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
  ;({ device: sam, id: samId } = await person('sam', 'sam@example.com'))
  ;({ device: robin, id: robinId } = await person('robin', 'robin@example.com'))
  room = (await owner.json(`/client/guilds/${t.config.guildId}/channels`, { method: 'POST', json: { name: 'Lounge', type: 2 } })).id
  for await (const packet of fs.createReadStream(FIXTURE).pipe(new prism.opus.OggDemuxer())) packets.push(packet as Buffer)
}, 60_000)

afterAll(() => t?.cleanup())

test('a voice channel keeps its name; people join, hear each other, and see who is speaking', async () => {
  const state = await owner.json('/client/state')
  expect(state.channels.find((c: { id: string }) => c.id === room)).toMatchObject({ type: 2, name: 'Lounge' })
  const a = await join(owner, room)
  const b = await join(sam, room, 'sam@example.com')
  await waitFor(async () => ((await robin.json('/client/state')).voice_states as any[]).length === 2 || undefined)
  const states = (await robin.json('/client/state')).voice_states
  expect(states.map((s: { user_id: string }) => s.user_id).sort()).toEqual([t.config.ownerUserId, samId].sort())
  for (const p of packets.slice(0, 5)) b.ws.send(opusFrame(p))
  await waitFor(() => (a.audio.length === 5 ? true : undefined))
  expect(a.audio.every((f) => f.userId === samId)).toBe(true)
  expect(a.audio.map((f) => f.opus)).toEqual(packets.slice(0, 5))
  // Nobody hears themselves; both see sam speaking, then stop.
  expect(b.audio).toEqual([])
  await waitFor(() => a.text.find((m) => m.op === 'speaking' && m.user_id === samId && m.speaking))
  await waitFor(() => b.text.find((m) => m.op === 'speaking' && m.user_id === samId && !m.speaking))
  a.ws.close()
  b.ws.close()
  await waitFor(async () => ((await robin.json('/client/state')).voice_states as any[]).length === 0 || undefined)
})

test('PCM from a browser without an encoder arrives as Opus', async () => {
  const a = await join(owner, room)
  const b = await join(sam, room, 'sam@example.com')
  const pcm = Buffer.alloc(1920)
  for (let i = 0; i < 960; i++) pcm.writeInt16LE(Math.round(6000 * Math.sin(i / 8)), i * 2)
  // The encoder loads on the first PCM frame; keep sending until frames come through.
  for (let i = 0; i < 50 && a.audio.length < 3; i++) {
    b.ws.send(Buffer.concat([Buffer.from([1]), pcm]))
    await new Promise((r) => setTimeout(r, 20))
  }
  expect(a.audio.length).toBeGreaterThan(0)
  const decoder = new OpusScript(48000, 1)
  expect(decoder.decode(a.audio[0]!.opus).length).toBe(1920)
  decoder.delete()
  a.ws.close()
  b.ws.close()
})

test('muted people send nothing, deafened people hear nothing', async () => {
  const a = await join(owner, room)
  const b = await join(sam, room, 'sam@example.com')
  b.ws.send(JSON.stringify({ op: 'state', self_mute: true, self_deaf: false }))
  a.ws.send(JSON.stringify({ op: 'state', self_mute: false, self_deaf: true }))
  await waitFor(async () => ((await robin.json('/client/state')).voice_states as any[]).some((s) => s.user_id === samId && s.self_mute) || undefined)
  b.ws.send(opusFrame(packets[0]!))
  a.ws.send(opusFrame(packets[1]!))
  // Sam (muted) still hears the owner (deafened, not muted); the owner hears nobody.
  await waitFor(() => (b.audio.length === 1 ? true : undefined))
  await new Promise((r) => setTimeout(r, 200))
  expect(a.audio).toEqual([])
  a.ws.close()
  b.ws.close()
})

test('joining again moves the person; the earlier connection closes', async () => {
  const first = await join(owner, room)
  const other = await pairedDevice(t.hub, 'owner-phone')
  const second = await join(other, room)
  expect(await first.closed).toBe(4000)
  second.ws.close()
})

test('only people who may: no session, a foreign page, a hidden channel, no Connect, no Speak', async () => {
  const refused = (headers: Record<string, string>, channel = room) =>
    new Promise<number>((resolve) => {
      const ws = new WebSocket(`ws://127.0.0.1:${t.hub.port}/client/voice?channel=${channel}`, { headers })
      ws.once('unexpected-response', (_req, res) => resolve(res.statusCode ?? 0))
      ws.once('open', () => resolve(101))
      ws.once('error', () => resolve(0))
    })
  expect(await refused({ origin: owner.origin, 'tailscale-user-login': LOGIN })).toBe(401)
  expect(await refused({ origin: 'https://evil.example', cookie: owner.cookie!, 'tailscale-user-login': LOGIN })).toBe(403)
  const general = (await owner.json('/client/state')).channels.find((c: { name: string }) => c.name === 'general').id
  expect(await refused({ origin: owner.origin, cookie: owner.cookie!, 'tailscale-user-login': LOGIN }, general)).toBe(404)
  // Robin may see the room but not join it; Sam may join but not speak.
  await owner.json(`/client/channels/${room}/permissions/${robinId}`, { method: 'PUT', json: { type: 1, allow: '0', deny: String(P.CONNECT) } })
  expect(await refused({ origin: robin.origin, cookie: robin.cookie!, 'tailscale-user-login': 'robin@example.com' })).toBe(403)
  await owner.json(`/client/channels/${room}/permissions/${samId}`, { method: 'PUT', json: { type: 1, allow: '0', deny: String(P.SPEAK) } })
  const a = await join(owner, room)
  const b = await join(sam, room, 'sam@example.com')
  b.ws.send(opusFrame(packets[0]!))
  await waitFor(() => b.text.find((m) => m.op === 'error'))
  expect(a.audio).toEqual([])
  a.ws.close()
  b.ws.close()
  await owner.fetch(`/client/channels/${room}/permissions/${samId}`, { method: 'DELETE' })
  await owner.fetch(`/client/channels/${room}/permissions/${robinId}`, { method: 'DELETE' })
})

test("a voice channel's chat takes messages from people who may send them, and only from them", async () => {
  const sent = await sam.json(`/client/channels/${room}/messages`, { method: 'POST', json: { content: 'Is the build green?' } })
  expect(sent).toMatchObject({ channel_id: room, content: 'Is the build green?', author: { id: samId } })
  // It is the room's own history: readable without joining, by anyone who can see the room.
  const page = await robin.json(`/client/channels/${room}/messages?limit=5`)
  expect(page.messages.map((m: { content: string }) => m.content)).toEqual(['Is the build green?'])
  // Without Send Messages the chat is read-only; joining and speaking are separate permissions.
  await owner.json(`/client/channels/${room}/permissions/${samId}`, { method: 'PUT', json: { type: 1, allow: '0', deny: String(P.SEND_MESSAGES) } })
  expect((await sam.fetch(`/client/channels/${room}/messages`, { method: 'POST', json: { content: 'Still there?' } })).status).toBe(403)
  const a = await join(sam, room, 'sam@example.com')
  a.ws.close()
  await owner.fetch(`/client/channels/${room}/permissions/${samId}`, { method: 'DELETE' })
  // The other checks hold: nothing empty, nothing in a channel the person cannot see, nothing in a category.
  expect((await sam.fetch(`/client/channels/${room}/messages`, { method: 'POST', json: { content: ' ' } })).status).toBe(400)
  await owner.json(`/client/channels/${room}/permissions/${robinId}`, { method: 'PUT', json: { type: 1, allow: '0', deny: String(P.VIEW_CHANNEL) } })
  expect((await robin.fetch(`/client/channels/${room}/messages`, { method: 'POST', json: { content: 'Hello' } })).status).toBe(404)
  await owner.fetch(`/client/channels/${room}/permissions/${robinId}`, { method: 'DELETE' })
  const category = (await owner.json(`/client/guilds/${t.config.guildId}/channels`, { method: 'POST', json: { name: 'Rooms', type: 4 } })).id
  expect((await owner.fetch(`/client/channels/${category}/messages`, { method: 'POST', json: { content: 'Hello' } })).status).toBe(400)
})

test('a bot in the voice channel hears people, and people hear the bot', async () => {
  const bot = await t.hub.store.addBot('desk-pc')
  await t.hub.reload()
  // A bot on the hub machine trusts the certificate the hub writes, and only it.
  const certFile = t.hub.options.paths.voiceCert
  expect(fs.statSync(certFile).mode & 0o777).toBe(0o600)
  const cert = fs.readFileSync(certFile, 'utf8')
  expect(cert).toBe(t.hub.twin.voice!.certificate)
  tls.setDefaultCACertificates([...tls.getCACertificates('default'), cert])
  const client = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildVoiceStates], rest: { api: `${t.hub.localUrl}/api`, version: '10' } })
  const ready = new Promise<void>((resolve) => client.once('clientReady', () => resolve()))
  await client.login(`${bot.clientId}:${bot.secret}`)
  await ready
  try {
    const guild = client.guilds.cache.get(t.config.guildId)!
    const connection = joinVoiceChannel({ guildId: t.config.guildId, channelId: room, adapterCreator: guild.voiceAdapterCreator, selfDeaf: false, daveEncryption: false })
    await entersState(connection, VoiceConnectionStatus.Ready, 8_000)
    const a = await join(owner, room)
    // The bot is in the room for people too.
    await waitFor(async () => ((await owner.json('/client/state')).voice_states as any[]).some((s) => s.user_id === t.config.botUserId) || undefined)
    // A person speaks: the bot's receiver gets the same frames, from that person.
    const received: Buffer[] = []
    const heard = new Promise<string>((resolve) =>
      connection.receiver.speaking.once('start', (userId) => {
        connection.receiver.subscribe(userId, { end: { behavior: EndBehaviorType.AfterSilence, duration: 200 } }).on('data', (p: Buffer) => received.push(p))
        resolve(userId)
      }),
    )
    for (const p of packets.slice(0, 10)) {
      a.ws.send(opusFrame(p))
      await new Promise((r) => setTimeout(r, 20))
    }
    expect(await heard).toBe(t.config.ownerUserId)
    await waitFor(() => (received.length >= 8 ? true : undefined))
    expect(packets.slice(0, 10)).toEqual(expect.arrayContaining(received))
    // The bot speaks: the person gets its frames.
    const player = createAudioPlayer()
    connection.subscribe(player)
    player.play(createAudioResource(fs.createReadStream(FIXTURE), { inputType: StreamType.OggOpus }))
    await waitFor(() => (a.audio.filter((f) => f.userId === t.config.botUserId).length >= 5 ? true : undefined), { timeout: 10_000 })
    connection.destroy()
    a.ws.close()
  } finally {
    await client.destroy()
  }
}, 60_000)

test('whoever loses Speak, Connect or their place in the server is silent or out of voice with the reply', async () => {
  const { device: kit, id: kitId } = await person('kit', 'kit@example.com')
  const overwrite = `/client/channels/${room}/permissions/${kitId}`
  const a = await join(owner, room)
  let b = await join(kit, room, 'kit@example.com')
  a.ws.send(opusFrame(packets[0]!))
  b.ws.send(opusFrame(packets[0]!))
  await waitFor(() => a.audio.length === 1 && b.audio.length === 1)

  // Speak taken: the next frame is refused, and nobody hears it.
  await owner.json(overwrite, { method: 'PUT', json: { type: 1, allow: '0', deny: String(P.SPEAK) } })
  b.ws.send(opusFrame(packets[1]!))
  await waitFor(() => b.text.find((m) => m.op === 'error'))
  expect(a.audio).toHaveLength(1)

  // Connect taken: out of the room when the reply arrives, and what is said next is not heard.
  await owner.json(overwrite, { method: 'PUT', json: { type: 1, allow: '0', deny: String(P.CONNECT) } })
  expect((await owner.json('/client/state')).voice_states.map((s: { user_id: string }) => s.user_id)).toEqual([t.config.ownerUserId])
  for (const packet of packets.slice(0, 5)) a.ws.send(opusFrame(packet))
  expect(await b.closed).toBe(4003)
  expect(b.audio).toHaveLength(1)

  // Removed from the server: the same.
  await owner.fetch(overwrite, { method: 'DELETE' })
  b = await join(kit, room, 'kit@example.com')
  await waitFor(async () => (await owner.json('/client/state')).voice_states.length === 2)
  expect((await owner.fetch(`/client/guilds/${t.config.guildId}/members/${kitId}`, { method: 'DELETE' })).ok).toBe(true)
  expect((await owner.json('/client/state')).voice_states.map((s: { user_id: string }) => s.user_id)).toEqual([t.config.ownerUserId])
  for (const packet of packets.slice(0, 5)) a.ws.send(opusFrame(packet))
  b.ws.send(opusFrame(packets[0]!))
  expect(await b.closed).toBe(4003)
  expect(b.audio).toEqual([])
  await new Promise((resolve) => setTimeout(resolve, 200))
  expect(a.audio).toHaveLength(1)
  a.ws.close()
})

// 15 seconds of speech: 750 frames of 20 ms, about 100 bytes each as Opus is, numbered.
const SPEECH = 750
const numbered = (i: number) => {
  const opus = Buffer.alloc(100, 0x55)
  opus.writeUInt16BE(i)
  return opus
}
const numbers = (s: Socket, userId: string) => s.audio.filter((f) => f.userId === userId).map((f) => f.opus.readUInt16BE(0))

test('a listener whose link stalls gets at most half a second of old audio, then hears what is said now', async () => {
  const a = await join(owner, room)
  const b = await join(sam, room, 'sam@example.com')
  const c = await join(robin, room, 'robin@example.com')
  await waitFor(async () => ((await robin.json('/client/state')).voice_states as any[]).length === 3 || undefined)
  // Sam's link stalls: the hub's writes to Sam stay in Sam's socket, as behind a link that stopped moving.
  const connections = (t.hub.voice as unknown as { connections: Set<{ userId: string; ws: WebSocket }> }).connections
  const toSam = (([...connections].find((x) => x.userId === samId)!.ws) as unknown as { _socket: NetSocket })._socket
  const logs = vi.spyOn(console, 'log').mockImplementation(() => {})
  process.env['VOCORUM_DEBUG'] = '1'
  try {
    toSam.cork()
    for (let i = 0; i < SPEECH; i++) a.ws.send(opusFrame(numbered(i)))
    // Robin's link is fine: every frame reaches Robin, so every frame has reached the relay.
    await waitFor(() => (numbers(c, t.config.ownerUserId).length === SPEECH ? true : undefined))
    toSam.uncork()
    // What is said after the link moves again reaches Sam.
    for (let i = SPEECH; i < SPEECH + 10; i++) {
      a.ws.send(opusFrame(numbered(i)))
      await new Promise((r) => setTimeout(r, 20))
    }
    await waitFor(() => (numbers(b, t.config.ownerUserId).at(-1) === SPEECH + 9 ? true : undefined))
    const heard = numbers(b, t.config.ownerUserId)
    const backlog = heard.filter((n) => n < SPEECH)
    // About 25 frames (half a second), the first ones, in order; none of the burst after them.
    expect(backlog.length).toBeGreaterThanOrEqual(23)
    expect(backlog.length).toBeLessThanOrEqual(28)
    expect(backlog).toEqual([...backlog.keys()])
    expect(heard.slice(backlog.length)).toEqual(Array.from({ length: 10 }, (_, i) => SPEECH + i))
    // With VOCORUM_DEBUG=1: one line when dropping starts, one when it stops, with ids only.
    const voice = logs.mock.calls.map((call) => String(call[0])).filter((line) => line.startsWith('[voice]') && line.includes(samId))
    expect(voice.filter((line) => /dropping/.test(line))).toHaveLength(1)
    expect(voice.filter((line) => /resumed/.test(line))).toHaveLength(1)
    expect(voice.find((line) => /resumed/.test(line))).toContain(`dropped ${SPEECH - backlog.length} frames`)
    expect(voice.join('\n')).not.toMatch(/sam@|\bsam\b/)
  } finally {
    delete process.env['VOCORUM_DEBUG']
    logs.mockRestore()
    a.ws.close()
    b.ws.close()
    c.ws.close()
  }
  await waitFor(async () => ((await robin.json('/client/state')).voice_states as any[]).length === 0 || undefined)
})

test('a listener whose link keeps up hears every frame, in order', async () => {
  const a = await join(owner, room)
  const b = await join(sam, room, 'sam@example.com')
  for (let i = 0; i < SPEECH; i++) a.ws.send(opusFrame(numbered(i)))
  await waitFor(() => (numbers(b, t.config.ownerUserId).length === SPEECH ? true : undefined))
  expect(numbers(b, t.config.ownerUserId)).toEqual([...Array(SPEECH).keys()])
  a.ws.close()
  b.ws.close()
})

test('people who talk hold an update; a room in which nobody has heard another for two hours does not', async () => {
  const hour = 3_600_000, holding = (later = 0) => t.hub.voice.holding(performance.now() + later)
  const asked = () => t.hub.lastCall(700, true)
  // Those the tests above left in a room.
  for (const { id } of await t.hub.store.listDevices()) t.hub.voice.disconnectDevice(id)
  expect(holding()).toBe(0)
  expect(await asked()).toMatchObject({ calls: 0 })
  const a = await join(owner, room), b = await join(sam, room, 'sam@example.com')
  expect([holding(), holding(2.1 * hour)]).toEqual([2, 0])
  // Each word one hears keeps the room, however long ago they came.
  const all = [...(t.hub.voice as unknown as { connections: Set<{ company: number }> }).connections]
  for (const c of all) c.company -= 30 * hour
  expect(holding()).toBe(0)
  a.ws.send(opusFrame(packets[0]!))
  await waitFor(() => holding() === 2)
  // An upload's last call does not ask for calls (going back to the version before).
  expect(await t.hub.lastCall(700)).toMatchObject({ calls: 0 })
  expect(await asked()).toMatchObject({ calls: 2 })
  b.ws.close()
  await waitFor(() => t.hub.voice.holding() === 1)
  expect([holding(1.9 * hour), holding(2.1 * hour)]).toEqual([1, 0])
  // The last call answers as soon as the room is empty.
  const call = t.hub.lastCall(20_000, true)
  a.ws.close()
  expect(await call).toMatchObject({ calls: 0 })
  expect((await call).waited_ms).toBeLessThan(10_000)
})

test('an update does not wait for a call without end: a day, then for the next pause, two days in any case', async () => {
  for (const { id } of await t.hub.store.listDevices()) t.hub.voice.disconnectDevice(id)
  const a = await join(owner, room), b = await join(sam, room, 'sam@example.com')
  const minute = 60_000, hour = 60 * minute, start = performance.now()
  const all = [...(t.hub.voice as unknown as { connections: Set<{ company: number }> }).connections]
  // The hub asks every half hour; the last word was `quiet` before.
  const asks = (from: number, to: number, quiet: number) => {
    const said: number[] = []
    for (let at = from; at <= to; at += hour / 2) {
      for (const c of all) c.company = start + at - quiet
      said.push(t.hub.voice.holding(start + at))
    }
    return said
  }
  expect(new Set(asks(0, 23.5 * hour, 10 * minute))).toEqual(new Set([2]))
  // A day over: they still speak, then they pause. The switch asks once more, and hears the same.
  expect(asks(24 * hour, 25 * hour, minute)).toEqual([2, 2, 2])
  expect(asks(25.5 * hour, 26 * hour, 6 * minute)).toEqual([0, 0])
  expect(new Set(asks(26.5 * hour, 47.5 * hour, minute))).toEqual(new Set([2]))
  expect(asks(48 * hour, 48.5 * hour, 0)).toEqual([0, 0])
  // Another update, days later, begins its own wait.
  expect(asks(90 * hour, 90 * hour, 0)).toEqual([2])
  a.ws.close(); b.ws.close()
})
