// Who goes away without a goodbye (a phone out of range, a laptop asleep) is gone for the hub too,
// within a minute (pulse.ts). Who is there stays, also when it was the hub that was held up.
import { afterAll, beforeAll, expect, test } from 'vitest'
import WebSocket from 'ws'
import { askAll, usePulseClock } from 'discord-digital-twin/src/pulse'
import { LOGIN, pairedDevice, startTestHub, waitFor } from './helpers.ts'

let t: Awaited<ReturnType<typeof startTestHub>>
let laptop: WebSocket
let desk: WebSocket
let channel = ''
let ahead = 0
const sockets: WebSocket[] = []

beforeAll(async () => {
  usePulseClock(() => performance.now() + ahead)
  t = await startTestHub()
  const minted = await t.hub.store.addBot('laptop')
  await t.hub.reload()
  channel = (await t.hub.twin.simulateChannelCreate({ guildId: t.config.guildId, name: 'work', type: 0 })).id
  // A machine's bot, on a plain socket: discord.js would come straight back.
  laptop = new WebSocket(`ws://127.0.0.1:${t.hub.port}/gateway/?v=10&encoding=json`)
  sockets.push(laptop)
  await new Promise<void>((resolve, reject) => laptop.on('error', reject).on('message', (raw) => {
    const frame = JSON.parse(String(raw)) as { op: number; t: string | null }
    if (frame.op === 10) laptop.send(JSON.stringify({ op: 2, d: { token: `${minted.clientId}:${minted.secret}`, intents: 1, properties: {} } }))
    if (frame.t === 'READY') resolve()
  }))
})
afterAll(async () => {
  usePulseClock(() => performance.now())
  for (const ws of sockets) ws.terminate()
  await t?.cleanup()
})

async function open(name: string) {
  const device = await pairedDevice(t.hub, name)
  const ws = new WebSocket(`ws://127.0.0.1:${t.hub.port}/client/events`, { headers: { origin: device.origin, cookie: device.cookie!, 'tailscale-user-login': LOGIN } })
  sockets.push(ws)
  await new Promise((resolve, reject) => ws.once('message', resolve).once('error', reject))
  ws.send(JSON.stringify({ op: 'focus', d: { channel_id: channel, visible: true } }))
  await waitFor(() => t.hub.events.connections().some((c) => c.name === name && c.channelId === channel))
  return ws
}
const here = () => t.hub.events.connections().map((c) => c.name).sort()
// One round 15 seconds on: `there` have been asked and their answer has come.
async function round(...there: WebSocket[]) {
  ahead += 15_000
  const answered = there.map((ws) => new Promise((resolve) => ws.once('ping', resolve)))
  askAll()
  await Promise.all(answered)
  await new Promise((resolve) => setTimeout(resolve, 50))
}
// Nothing is read or answered any more, and nobody is told.
const vanish = (ws: WebSocket) => (ws as unknown as { _socket: { pause(): void } })._socket.pause()

test('a phone that vanishes with a chat open no longer reads it, and a laptop asleep is not online', async () => {
  const phone = await open('phone')
  desk = await open('desk')
  const online = async () => (await t.hub.presence.snapshotFor(t.config.ownerUserId))[t.config.botUserId]?.machines?.[0]?.online
  expect(t.hub.events.reading(t.config.ownerUserId, channel).size).toBe(2)
  expect(await online()).toBe(true)
  vanish(phone)
  vanish(laptop)
  await round(desk)
  await round(desk)
  // A lift, a tunnel: half a minute without an answer is nothing.
  expect(here()).toEqual(['desk', 'phone'])
  await round(desk)
  await round(desk)
  await waitFor(() => here().join() === 'desk')
  expect(t.hub.events.reading(t.config.ownerUserId, channel).size).toBe(1)
  await waitFor(async () => (await online()) === false)
})

test('a hub that was held up asks before it gives anyone up', async () => {
  ahead += 600_000
  const answered = new Promise((resolve) => desk.once('ping', resolve))
  askAll()
  await answered
  expect(here()).toEqual(['desk'])
  for (let i = 0; i < 4; i++) await round(desk)
  expect(here()).toEqual(['desk'])
})
