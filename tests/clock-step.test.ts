// A time sync can set the wall clock forward at any moment. On one machine it did so by two seconds
// every half minute, all day, and a wait counted on Date.now() lost those seconds each time: a bot
// had one second to acknowledge a click instead of three. Every short wait of the hub is counted
// on the monotonic clock; the wall clock is for stamps that are stored or shown. Each case here
// sets the wall clock forward under a wait and reads, on the monotonic clock, that it kept its time.
// (The same for a typing notice, a job's pace and a repeated push: live-runs, jobs and
// notifications tests.)

import http from 'node:http'
import net from 'node:net'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { knownSender, trackRequests } from 'discord-digital-twin/src'
import { DiscordVoiceServer } from '../vendor/discord-digital-twin/src/voice.ts'
import { startTestHub, waitFor, wallClockForward } from './helpers.ts'

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
let t: Awaited<ReturnType<typeof startTestHub>>
const servers: http.Server[] = []
const sockets: net.Socket[] = []

beforeAll(async () => {
  t = await startTestHub()
})
afterAll(async () => {
  for (const socket of sockets) socket.destroy()
  await Promise.all(servers.map((server) => new Promise((resolve) => server.close(resolve))))
  await t.cleanup()
})

test('a bot keeps its three seconds to acknowledge when the wall clock is set forward', async () => {
  // No bot answers this one: the wait runs its whole time.
  const api = t.hub.api as unknown as { waitForAck(id: string, trace: { channel: string; kind: string }): Promise<{ acknowledged: boolean }> }
  const started = performance.now()
  const answer = api.waitForAck('1', { channel: '1', kind: 'clock' })
  await sleep(200)
  const back = wallClockForward(2500)
  try {
    expect((await answer).acknowledged).toBe(false)
    expect(performance.now() - started).toBeGreaterThanOrEqual(3000)
  } finally {
    back()
  }
})

// A server that counts its requests as the hub's listeners do, and an upload to it from a known
// sender: a byte every 40 ms until quiet(), never whole.
async function receiving() {
  const server = http.createServer((req, res) => {
    knownSender(req)
    req.on('data', () => {})
    req.on('end', () => res.end('ok'))
  })
  const requests = trackRequests(server)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  servers.push(server)
  const socket = net.connect((server.address() as net.AddressInfo).port, '127.0.0.1')
  sockets.push(socket)
  socket.on('error', () => {})
  await new Promise((resolve) => socket.once('connect', resolve))
  socket.write('POST /file HTTP/1.1\r\nHost: x\r\nContent-Length: 1000000\r\nConnection: close\r\n\r\n')
  const timer = setInterval(() => socket.write('a'), 40)
  await waitFor(() => requests.uploads === 1)
  return { requests, quiet: () => clearInterval(timer), end: () => (clearInterval(timer), socket.destroy()) }
}

test('the last call keeps its whole time for an upload that goes on', async () => {
  const upload = await receiving()
  const started = performance.now()
  const call = upload.requests.uploadsDone(1500)
  await sleep(150)
  const back = wallClockForward(2000)
  try {
    // Still arriving when the time was up, and the time was the whole of it.
    expect(await call).toBe(1)
    expect(performance.now() - started).toBeGreaterThanOrEqual(1500)
  } finally {
    back()
    upload.end()
  }
})

test('the last call gives a silent upload its whole stall time', async () => {
  const upload = await receiving()
  upload.quiet()
  await sleep(150)
  const started = performance.now()
  const call = upload.requests.uploadsDone(20_000, 1500)
  await sleep(150)
  const back = wallClockForward(2000)
  try {
    expect(await call).toBe(1)
    const took = performance.now() - started
    expect(took).toBeGreaterThanOrEqual(1500)
    // Given up as silent, long before the call's own 20 s.
    expect(took).toBeLessThan(10_000)
  } finally {
    back()
    upload.end()
  }
})

test('a wall clock set forward in the middle of a sentence is not a pause: no new talk spurt', () => {
  const voice = new DiscordVoiceServer()
  const live = (voice as unknown as { live: Map<string, { sequence: number }> }).live
  const frame = { guildId: '1', channelId: '2', userId: '3', opus: Buffer.alloc(3) }
  voice.sendFrame(frame)
  const sender = live.get('3')!
  const sequence = sender.sequence
  const back = wallClockForward(2000)
  try {
    voice.sendFrame(frame)
    // The same talk spurt, one frame on.
    expect(live.get('3')).toBe(sender)
    expect(sender.sequence).toBe((sequence + 1) & 0xffff)
  } finally {
    back()
  }
})
