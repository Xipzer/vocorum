// Talk to a thread: a person opens a talk room on a thread he can read (/client/voice?channel=<thread>&talk=1),
// and the Talk bot (the own bot user of the machine named "talk") joins it, hears him and answers aloud.
// The room is his alone: another person is refused, no other bot is let in, nobody else sees it, and it
// closes, the bot with it, when he leaves.

import fs from 'node:fs'
import path from 'node:path'
import tls from 'node:tls'
import { afterAll, beforeAll, expect, test } from 'vitest'
import WebSocket from 'ws'
import { Client, GatewayIntentBits, type VoiceState } from 'discord.js'
import { EndBehaviorType, StreamType, VoiceConnectionStatus, createAudioPlayer, createAudioResource, entersState, joinVoiceChannel } from '../vendor/discord-digital-twin/node_modules/@discordjs/voice/dist/index.js'
// @ts-ignore prism-media ships no types
import prism from '../vendor/discord-digital-twin/node_modules/prism-media/src/index.js'
import { generateSnowflake } from 'discord-digital-twin/src'
import { P } from '../src/access.ts'
import { LOGIN, TestDevice, pairedDevice, startTestHub, waitFor } from './helpers.ts'

const FIXTURE = path.resolve(import.meta.dirname, '../vendor/discord-digital-twin/tests/fixtures/voice-hello.ogg')

let t: Awaited<ReturnType<typeof startTestHub>>
let owner: TestDevice
let sam: TestDevice
let samId = ''
let thread = ''
let hidden = ''
let general = ''
let packets: Buffer[] = []
let talk: { clientId: string; secret: string }
let other: { clientId: string; secret: string }
let talkId = ''

type Socket = { ws: WebSocket; text: any[]; audio: Array<{ userId: string; opus: Buffer }>; closed: Promise<number> }

const url = (channel: string, talkRoom = true) => `ws://127.0.0.1:${t.hub.port}/client/voice?channel=${channel}${talkRoom ? '&talk=1' : ''}`

async function open(device: TestDevice, channel: string, login = LOGIN): Promise<Socket> {
  const ws = new WebSocket(url(channel), { headers: { origin: device.origin, cookie: device.cookie!, 'tailscale-user-login': login } })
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

const refused = (device: TestDevice, channel: string, login = LOGIN, talkRoom = true) =>
  new Promise<number>((resolve) => {
    const ws = new WebSocket(url(channel, talkRoom), { headers: { origin: device.origin, cookie: device.cookie!, 'tailscale-user-login': login } })
    ws.once('unexpected-response', (_req, res) => resolve(res.statusCode ?? 0))
    ws.once('open', () => { ws.close(); resolve(101) })
    ws.once('error', () => resolve(0))
  })

const opusFrame = (opus: Buffer) => Buffer.concat([Buffer.from([0]), opus])

async function botClient(bot: { clientId: string; secret: string }) {
  const client = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildVoiceStates], rest: { api: `${t.hub.localUrl}/api`, version: '10' } })
  const ready = new Promise<void>((resolve) => client.once('clientReady', () => resolve()))
  await client.login(`${bot.clientId}:${bot.secret}`)
  await ready
  return client
}

const statesOf = async (device: TestDevice) => (await device.json('/client/state')).voice_states as Array<{ user_id: string; channel_id: string }>

beforeAll(async () => {
  t = await startTestHub()
  owner = await pairedDevice(t.hub, 'owner-laptop')
  const invite = await owner.json(`/client/guilds/${t.config.guildId}/invites`, { method: 'POST', json: { username: 'sam' } })
  samId = invite.user.id
  await t.hub.store.setProfile(samId, { tailscaleLogin: 'sam@example.com' })
  talk = await t.hub.store.addBot('talk')
  await t.hub.store.setBotUser('talk', 'Talk', generateSnowflake)
  other = await t.hub.store.addBot('desk-pc')
  await t.hub.reload()
  talkId = (await t.hub.store.botUsers()).get('talk')!.userId
  sam = new TestDevice(t.hub, { 'tailscale-user-login': 'sam@example.com' })
  await sam.pair(invite.code)
  general = (await owner.json('/client/state')).channels.find((c: { name: string }) => c.name === 'general').id
  const start = async (channel: string, name: string) => {
    const m = await owner.json(`/client/channels/${channel}/messages`, { method: 'POST', json: { content: `Start ${name}` } })
    return (await owner.json(`/client/channels/${channel}/messages/${m.id}/threads`, { method: 'POST', json: { name } })).id as string
  }
  thread = await start(general, 'Plans')
  const secret = (await owner.json(`/client/guilds/${t.config.guildId}/channels`, { method: 'POST', json: { name: 'secret', type: 0 } })).id
  await owner.json(`/client/channels/${secret}/permissions/${samId}`, { method: 'PUT', json: { type: 1, allow: '0', deny: String(P.VIEW_CHANNEL) } })
  hidden = await start(secret, 'Hidden plans')
  for await (const packet of fs.createReadStream(FIXTURE).pipe(new prism.opus.OggDemuxer())) packets.push(packet as Buffer)
  tls.setDefaultCACertificates([...tls.getCACertificates('default'), fs.readFileSync(t.hub.options.paths.voiceCert, 'utf8')])
}, 60_000)

afterAll(() => t?.cleanup())

test('a talk room needs a thread he can read; one person at a time', async () => {
  // Not a thread, and a thread he cannot see.
  expect(await refused(owner, general)).toBe(404)
  expect(await refused(sam, hidden, 'sam@example.com')).toBe(404)
  // A thread is not a voice channel without talk=1.
  expect(await refused(owner, thread, LOGIN, false)).toBe(404)
  const a = await open(owner, thread)
  // Sam can read the thread, but the room is the owner's while he is in it.
  expect(await refused(sam, thread, 'sam@example.com')).toBe(409)
  a.ws.close()
  await a.closed
  const b = await open(sam, thread, 'sam@example.com')
  b.ws.close()
  await b.closed
})

test('the Talk bot is told, joins, hears him, and he hears it; nobody else sees the room or is let in', async () => {
  const bot = await botClient(talk)
  const stranger = await botClient(other)
  try {
    const told = new Promise<VoiceState>((resolve) => bot.on('voiceStateUpdate', (_o, n) => { if (n.channelId === thread && n.id === t.config.ownerUserId) resolve(n) }))
    const a = await open(owner, thread)
    expect((await told).channelId).toBe(thread)
    // Sam, who can read the thread, does not see the owner in it.
    expect((await statesOf(sam)).filter((s) => s.channel_id === thread)).toEqual([])
    expect((await statesOf(owner)).filter((s) => s.channel_id === thread).map((s) => s.user_id)).toEqual([t.config.ownerUserId])
    // Another machine's bot is not let in: it gets no voice server.
    const guildOf = (c: Client) => c.guilds.cache.get(t.config.guildId)!
    const intruder = joinVoiceChannel({ guildId: t.config.guildId, channelId: thread, adapterCreator: guildOf(stranger).voiceAdapterCreator, selfDeaf: false, daveEncryption: false, group: 'stranger' })
    await expect(entersState(intruder, VoiceConnectionStatus.Ready, 2_000)).rejects.toThrow()
    intruder.destroy()
    expect((await statesOf(owner)).some((s) => s.user_id === t.config.botUserId && s.channel_id === thread)).toBe(false)
    // The Talk bot is.
    const connection = joinVoiceChannel({ guildId: t.config.guildId, channelId: thread, adapterCreator: guildOf(bot).voiceAdapterCreator, selfDeaf: false, daveEncryption: false })
    await entersState(connection, VoiceConnectionStatus.Ready, 8_000)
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
    const player = createAudioPlayer()
    connection.subscribe(player)
    player.play(createAudioResource(fs.createReadStream(FIXTURE), { inputType: StreamType.OggOpus }))
    await waitFor(() => (a.audio.filter((f) => f.userId === talkId).length >= 5 ? true : undefined), { timeout: 10_000 })
    // He leaves: the room closes and the bot is out of it.
    const out = new Promise<void>((resolve) => bot.on('voiceStateUpdate', (_o, n) => { if (n.id === talkId && !n.channelId) resolve() }))
    a.ws.close()
    await out
    await waitFor(async () => ((await statesOf(owner)).every((s) => s.channel_id !== thread) ? true : undefined))
    connection.destroy()
  } finally {
    await bot.destroy()
    await stranger.destroy()
  }
}, 60_000)

test('losing the thread closes his talk room', async () => {
  const s = await open(sam, thread, 'sam@example.com')
  await owner.json(`/client/channels/${general}/permissions/${samId}`, { method: 'PUT', json: { type: 1, allow: '0', deny: String(P.VIEW_CHANNEL) } })
  expect(await s.closed).toBe(4003)
  await owner.fetch(`/client/channels/${general}/permissions/${samId}`, { method: 'DELETE' })
})

test('a Talk bot that goes again as it gets what was kept: the next one gets the rest, and no new minute begins', async () => {
  const say = (hears: string) => fetch(`${t.hub.localUrl}/hub/talk/hears`, { method: 'POST', headers: { authorization: `Bot ${talk.clientId}:${talk.secret}`, 'content-type': 'application/json' }, body: JSON.stringify({ channel_id: thread, hears }) }).then((r) => r.status)
  const voice = t.hub.twin.voice!, { listens, sendFrame } = voice, now = performance.now.bind(performance)
  const got: Buffer[] = []
  let there = false, later = 0
  voice.listens = () => there
  voice.sendFrame = ({ opus }) => { if (there) got.push(opus) }
  performance.now = () => now() + later
  try {
    const a = await open(owner, thread)
    const states = () => a.text.filter((m) => m.op === 'hears').map((m) => m.hears)
    const words = Array.from({ length: 300 }, (_, i) => Buffer.from([0xf8, i >> 8, i & 255, 1]))
    for (const word of words) a.ws.send(opusFrame(word))
    await waitFor(() => states().length === 1)
    await new Promise((r) => setTimeout(r, 300))
    there = true
    expect(await say('soon')).toBe(200)
    await waitFor(() => got.length > 60)
    there = false
    await new Promise((r) => setTimeout(r, 300))
    expect(got.length).toBeLessThan(300)
    there = true
    expect(await say('soon')).toBe(200)
    await waitFor(() => got.some((opus) => opus.equals(words.at(-1)!)))
    expect(got.filter((opus) => opus.length === 4)).toEqual(words)
    // It goes and comes for a minute, and never hears him.
    there = false
    later = 61_000
    a.ws.send(opusFrame(words[0]!))
    await waitFor(() => states().includes('not'))
    expect(states()).toEqual(['soon', 'not'])
    a.ws.close()
    await a.closed
  } finally {
    Object.assign(voice, { listens, sendFrame })
    performance.now = now
  }
}, 60_000)

test('until the Talk bot is there he is told on every device he goes on with; the bot alone says that it hears him', async () => {
  const say = (hears: unknown, bot = talk) => fetch(`${t.hub.localUrl}/hub/talk/hears`, { method: 'POST', headers: { authorization: `Bot ${bot.clientId}:${bot.secret}`, 'content-type': 'application/json' }, body: JSON.stringify({ channel_id: thread, hears }) }).then((r) => r.status)
  const states = (s: Socket) => s.text.filter((m) => m.op === 'hears').map((m) => m.hears)
  const a = await open(owner, thread)
  await waitFor(() => states(a).length === 1)
  expect([await say('soon', other), await say('perhaps')]).toEqual([403, 400])
  const b = await open(await pairedDevice(t.hub, 'owner-phone'), thread)
  await waitFor(() => states(b).length === 1)
  expect([states(a), states(b)]).toEqual([['soon'], ['soon']])
  // More than half a minute of what he says is not kept: he is told that it is lost.
  for (let i = 0; i < 1600; i++) b.ws.send(opusFrame(packets[i % packets.length]!))
  await waitFor(() => states(b).length === 2)
  expect(await say('yes')).toBe(200)
  await waitFor(() => states(b).length === 3)
  expect(states(b)).toEqual(['soon', 'not', 'yes'])
  b.ws.close()
  await b.closed
  // The next talk knows nothing of it.
  const c = await open(owner, thread)
  await waitFor(() => states(c).length === 1)
  expect(states(c)).toEqual(['soon'])
  c.ws.close()
  await c.closed
}, 60_000)
