// How fast an agent talks to each listener (VOCORUM_VOICE_SPEED=1): his speed is kept per person, and the bot in his room
// (one with its own user, here the Talk bot) is told the whole state: on joining, on a change, on hold on
// and off, again every 2 s while he holds, again after it identifies anew, and hold:false when he leaves.
// Hold is 1.5 times his speed, up to the clear limit of 2.

import { afterAll, beforeAll, expect, test } from 'vitest'
import WebSocket from 'ws'
import { Client, GatewayIntentBits } from 'discord.js'
import { generateSnowflake } from 'discord-digital-twin/src'
import { LOGIN, TestDevice, pairedDevice, startTestHub, waitFor } from './helpers.ts'
import { holdRate, VoiceSpeed } from '../src/voice-speed.ts'

type Speed = { guild_id: string; channel_id: string; user_id: string; rate: number; hold: boolean; hold_rate: number }

let t: Awaited<ReturnType<typeof startTestHub>>
let owner: TestDevice
let thread = ''
let bot: Client
const told: Array<Speed & { at: number }> = []
const before = process.env['VOCORUM_VOICE_SPEED']

beforeAll(async () => {
  process.env['VOCORUM_VOICE_SPEED'] = '1'
  t = await startTestHub()
  owner = await pairedDevice(t.hub, 'owner-laptop')
  const talk = await t.hub.store.addBot('talk')
  await t.hub.store.setBotUser('talk', 'Talk', generateSnowflake)
  await t.hub.reload()
  const general = (await owner.json('/client/state')).channels.find((c: { name: string }) => c.name === 'general').id
  const m = await owner.json(`/client/channels/${general}/messages`, { method: 'POST', json: { content: 'Start Plans' } })
  thread = (await owner.json(`/client/channels/${general}/messages/${m.id}/threads`, { method: 'POST', json: { name: 'Plans' } })).id
  bot = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildVoiceStates], rest: { api: `${t.hub.localUrl}/api`, version: '10' } })
  bot.on('raw', (p: { t?: string; d?: Speed }) => { if (p.t === 'VOICE_LISTENER_SPEED') told.push({ ...p.d!, at: Date.now() }) })
  const ready = new Promise<void>((resolve) => bot.once('clientReady', () => resolve()))
  await bot.login(`${talk.clientId}:${talk.secret}`)
  await ready
}, 60_000)

afterAll(async () => {
  await bot?.destroy()
  await t?.cleanup()
  if (before === undefined) delete process.env['VOCORUM_VOICE_SPEED']
  else process.env['VOCORUM_VOICE_SPEED'] = before
})

async function open() {
  const ws = new WebSocket(`ws://127.0.0.1:${t.hub.port}/client/voice?channel=${thread}&talk=1`, { headers: { origin: owner.origin, cookie: owner.cookie!, 'tailscale-user-login': LOGIN } })
  const text: Array<{ op: string; rate?: number; hold_rate?: number; hold?: boolean }> = []
  ws.on('message', (data, binary) => { if (!binary) text.push(JSON.parse(String(data))) })
  await new Promise<void>((resolve, reject) => { ws.once('open', () => resolve()); ws.once('error', reject) })
  return { ws, text, closed: new Promise<void>((r) => ws.once('close', () => r())) }
}

const joinRoom = () => bot.guilds.cache.get(t.config.guildId)!.shard.send({ op: 4, d: { guild_id: t.config.guildId, channel_id: thread, self_mute: false, self_deaf: false } })

test('hold is 1.5 times his speed, up to 2', () => {
  expect(holdRate(1)).toBe(1.5)
  expect(holdRate(1.25)).toBe(1.88)
  expect(holdRate(1.5)).toBe(2)
  expect(holdRate(2)).toBe(2)
})

test('the bot in his room is told his speed, his hold and its end; his speed is kept for his next call', async () => {
  const a = await open()
  // Nobody there who can change it: nothing is said, and there is no button.
  await new Promise((resolve) => setTimeout(resolve, 2_500))
  expect(a.text.filter((m) => m.op === 'speed')).toEqual([])
  joinRoom()
  // Once the bot is in his room: the voice's own pace for someone who never chose.
  await waitFor(() => a.text.find((m) => m.op === 'speed'), { timeout: 6_000 })
  expect(a.text.find((m) => m.op === 'speed')).toEqual({ op: 'speed', rate: 1, hold_rate: 1.5, hold: false })
  // The bot is told when it is in his room.
  const first = await waitFor(() => told.find((s) => s.channel_id === thread), { timeout: 6_000 })
  expect(first).toEqual({ guild_id: t.config.guildId, channel_id: thread, user_id: t.config.ownerUserId, rate: 1, hold: false, hold_rate: 1.5, at: first.at })

  a.ws.send(JSON.stringify({ op: 'speed', rate: 1.25 }))
  await waitFor(() => told.find((s) => s.rate === 1.25))
  expect(told.at(-1)).toMatchObject({ rate: 1.25, hold: false, hold_rate: 1.88 })
  // Out of range is held to the clear limit.
  a.ws.send(JSON.stringify({ op: 'speed', rate: 9 }))
  await waitFor(() => told.at(-1)!.rate === 2)
  a.ws.send(JSON.stringify({ op: 'speed', rate: 1.25 }))
  await waitFor(() => told.at(-1)!.rate === 1.25)

  // Holding: said at once, then again every 2 s while held.
  const n = told.length
  a.ws.send(JSON.stringify({ op: 'hold', on: true }))
  await waitFor(() => told.length > n && told.at(-1)!.hold)
  await waitFor(() => told.filter((s, i) => i >= n && s.hold).length >= 2, { timeout: 4_000 })
  const held = told.filter((s, i) => i >= n && s.hold)
  expect(held[1]!.at - held[0]!.at).toBeLessThan(2_600)
  a.ws.send(JSON.stringify({ op: 'hold', on: false }))
  await waitFor(() => !told.at(-1)!.hold)

  // Held when he leaves: the bot hears hold:false.
  a.ws.send(JSON.stringify({ op: 'hold', on: true }))
  await waitFor(() => told.at(-1)!.hold)
  a.ws.close()
  await a.closed
  await waitFor(() => !told.at(-1)!.hold)

  // His next call starts at his own speed.
  const b = await open()
  joinRoom()
  await waitFor(() => b.text.find((m) => m.op === 'speed'), { timeout: 6_000 })
  expect(b.text.find((m) => m.op === 'speed')).toMatchObject({ rate: 1.25, hold_rate: 1.88 })
  b.ws.close()
  await b.closed
}, 30_000)

test('without the switch only a talk room has a speed, once the Talk bot has said that it can', async () => {
  const plain = new VoiceSpeed(t.hub, false)
  const heard: Array<Record<string, unknown>> = []
  const listener = (talk: boolean) => ({ ws: { OPEN: 1, readyState: 1, send: (text: string) => heard.push({ talk, ...JSON.parse(text) }) } as unknown as WebSocket, userId: 'someone', guildId: t.config.guildId, channelId: thread, talk })
  await plain.joined(listener(true))
  await plain.joined(listener(false))
  expect(heard).toEqual([])
  plain.offered()
  expect(heard).toEqual([{ talk: true, op: 'speed', rate: 1, hold_rate: 1.5, hold: false }])
  plain.stop()

  const desk = await t.hub.store.addBot('desk-pc')
  await t.hub.reload()
  const refused = await fetch(`${t.hub.localUrl}/hub/talk/speed`, { method: 'POST', headers: { authorization: `Bot ${desk.clientId}:${desk.secret}` } })
  expect(refused.status).toBe(403)
})
