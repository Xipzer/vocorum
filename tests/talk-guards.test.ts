// Who may hear a talk room (voice.ts), after the Talk review (batch470):
//   K1  a device signed out mid-call leaves its talk room at once, so the Talk bot stops speaking to it;
//   K3  only the Talk bot is told who is in a talk room: another machine's bot hears nothing of it;
//   K4  a spoken message edited to other words is no longer marked as said aloud;
//   S1  the Talk bot comes into an open talk room only, never into a voice channel or a closed one.

import fs from 'node:fs'
import tls from 'node:tls'
import { afterAll, beforeAll, expect, test } from 'vitest'
import WebSocket from 'ws'
import { Client, GatewayIntentBits, type VoiceState } from 'discord.js'
import { VoiceConnectionStatus, entersState, joinVoiceChannel } from '../vendor/discord-digital-twin/node_modules/@discordjs/voice/dist/index.js'
import { generateSnowflake } from 'discord-digital-twin/src'
import { LOGIN, TestDevice, pairedDevice, startTestHub, waitFor } from './helpers.ts'

let t: Awaited<ReturnType<typeof startTestHub>>
let laptop: TestDevice
let phone: TestDevice
let thread = ''
let voiceChannel = ''
let talk: { clientId: string; secret: string }
let other: { clientId: string; secret: string }

type Socket = { ws: WebSocket; closed: Promise<number> }

async function open(device: TestDevice, channel: string): Promise<Socket> {
  const ws = new WebSocket(`ws://127.0.0.1:${t.hub.port}/client/voice?channel=${channel}&talk=1`, { headers: { origin: device.origin, cookie: device.cookie!, 'tailscale-user-login': LOGIN } })
  const s: Socket = { ws, closed: new Promise((r) => ws.once('close', (code) => r(code))) }
  await new Promise<void>((resolve, reject) => {
    ws.once('open', () => resolve())
    ws.once('unexpected-response', (_req, res) => reject(new Error(String(res.statusCode))))
    ws.once('error', reject)
  })
  return s
}

async function botClient(bot: { clientId: string; secret: string }) {
  const client = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildVoiceStates], rest: { api: `${t.hub.localUrl}/api`, version: '10' } })
  const ready = new Promise<void>((resolve) => client.once('clientReady', () => resolve()))
  await client.login(`${bot.clientId}:${bot.secret}`)
  await ready
  return client
}

const deviceId = async (name: string) => (await t.hub.store.listDevices()).find((d) => d.name === name)!.id

beforeAll(async () => {
  t = await startTestHub()
  laptop = await pairedDevice(t.hub, 'owner-laptop')
  phone = await pairedDevice(t.hub, 'owner-phone')
  talk = await t.hub.store.addBot('talk')
  await t.hub.store.setBotUser('talk', 'Talk', generateSnowflake)
  other = await t.hub.store.addBot('desk-pc')
  await t.hub.reload()
  const general = (await laptop.json('/client/state')).channels.find((c: { name: string }) => c.name === 'general').id
  const m = await laptop.json(`/client/channels/${general}/messages`, { method: 'POST', json: { content: 'Start Plans' } })
  thread = (await laptop.json(`/client/channels/${general}/messages/${m.id}/threads`, { method: 'POST', json: { name: 'Plans' } })).id
  voiceChannel = (await laptop.json(`/client/guilds/${t.config.guildId}/channels`, { method: 'POST', json: { name: 'Lounge', type: 2 } })).id
  tls.setDefaultCACertificates([...tls.getCACertificates('default'), fs.readFileSync(t.hub.options.paths.voiceCert, 'utf8')])
}, 60_000)

afterAll(() => t?.cleanup())

test('K1: a device signed out mid-call is out of its talk room at once, and the room closes', async () => {
  const s = await open(phone, thread)
  expect(t.hub.voice.talkOwner(thread)).toBe(t.config.ownerUserId)
  await laptop.json(`/client/devices/${await deviceId('owner-phone')}`, { method: 'DELETE' })
  expect(await Promise.race([s.closed, new Promise((r) => setTimeout(() => r('still open'), 3_000))])).toBe(4001)
  expect(t.hub.voice.talkOwner(thread)).toBeUndefined()
  expect(t.hub.voice.talker(thread)).toBeUndefined()
})

test('K1: a device revoked another way is put out by the next re-check', async () => {
  const again = await pairedDevice(t.hub, 'owner-tablet')
  const s = await open(again, thread)
  // Revoked in the store only (no disconnect): the re-check asks for the device too.
  await t.hub.store.revokeDevice(await deviceId('owner-tablet'))
  await t.hub.voice.recheck()
  expect(await Promise.race([s.closed, new Promise((r) => setTimeout(() => r('still open'), 3_000))])).toBe(4001)
  expect(t.hub.voice.talkOwner(thread)).toBeUndefined()
})

test('K3 and S1: only the Talk bot hears of the room; it comes into the open room only', async () => {
  const bot = await botClient(talk)
  const stranger = await botClient(other)
  const overheard: Array<string | null> = []
  stranger.on('voiceStateUpdate', (o: VoiceState, n: VoiceState) => { if (o.channelId === thread || n.channelId === thread || n.id === t.config.ownerUserId) overheard.push(n.channelId) })
  const guildOf = (c: Client) => c.guilds.cache.get(t.config.guildId)!
  try {
    // S1: no room yet, and a voice channel is not a talk room: the Talk bot is not let in.
    for (const channel of [thread, voiceChannel]) {
      const early = joinVoiceChannel({ guildId: t.config.guildId, channelId: channel, adapterCreator: guildOf(bot).voiceAdapterCreator, selfDeaf: false, daveEncryption: false, group: `early-${channel}` })
      await expect(entersState(early, VoiceConnectionStatus.Ready, 2_000)).rejects.toThrow()
      early.destroy()
    }
    const told = new Promise<VoiceState>((resolve) => bot.on('voiceStateUpdate', (_o, n) => { if (n.channelId === thread && n.id === t.config.ownerUserId) resolve(n) }))
    const s = await open(laptop, thread)
    expect((await told).channelId).toBe(thread)
    const connection = joinVoiceChannel({ guildId: t.config.guildId, channelId: thread, adapterCreator: guildOf(bot).voiceAdapterCreator, selfDeaf: false, daveEncryption: false })
    await entersState(connection, VoiceConnectionStatus.Ready, 8_000)
    // A bot that connects now is not shown the room either.
    const late = await botClient(other)
    expect(guildOf(late).voiceStates.cache.filter((v) => v.channelId === thread).size).toBe(0)
    await late.destroy()
    const out = new Promise<void>((resolve) => bot.on('voiceStateUpdate', (_o, n) => { if (n.id !== t.config.ownerUserId && !n.channelId) resolve() }))
    s.ws.close()
    await s.closed
    await out
    connection.destroy()
    // A last event, after which nothing about the room can still be on its way.
    await t.hub.twin.setUserVoiceChannel({ userId: t.config.ownerUserId, guildId: t.config.guildId, channelId: voiceChannel })
    await waitFor(() => (overheard.includes(voiceChannel) ? true : undefined))
    await t.hub.twin.setUserVoiceChannel({ userId: t.config.ownerUserId, guildId: t.config.guildId, channelId: null })
    expect(overheard.filter((c) => c === thread)).toEqual([])
    expect(overheard.slice(0, 1)).toEqual([voiceChannel])
  } finally {
    await bot.destroy()
    await stranger.destroy()
  }
}, 60_000)

test('K4: a spoken message edited to other words is no longer said aloud', async () => {
  const s = await open(laptop, thread)
  try {
    const say = await fetch(`${t.hub.localUrl}/hub/talk/messages`, { method: 'POST', headers: { authorization: `Bot ${talk.clientId}:${talk.secret}`, 'content-type': 'application/json' }, body: JSON.stringify({ channel_id: thread, user_id: t.config.ownerUserId, content: 'Yes, ship it' }) })
    expect(say.status).toBe(200)
    const spoken = (await say.json()) as { id: string; talk?: boolean }
    expect(spoken.talk).toBe(true)
    const read = async () => ((await laptop.json(`/client/channels/${thread}/messages`)).messages as Array<{ id: string; talk?: boolean; content: string }>).find((m) => m.id === spoken.id)!
    // The same words again: still what he said.
    await laptop.json(`/client/channels/${thread}/messages/${spoken.id}`, { method: 'PATCH', json: { content: 'Yes, ship it' } })
    expect((await read()).talk).toBe(true)
    const edited = await laptop.json(`/client/channels/${thread}/messages/${spoken.id}`, { method: 'PATCH', json: { content: 'Typed later: delete the branch' } })
    expect(edited.talk).toBeUndefined()
    expect(await read()).toMatchObject({ content: 'Typed later: delete the branch' })
    expect((await read()).talk).toBeUndefined()
  } finally {
    s.ws.close()
    await s.closed
  }
})
