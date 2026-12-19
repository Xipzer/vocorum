// A hub that stops (every update restarts it) drops nothing it had taken in: a request in flight is
// answered, and a device gets a close frame instead of a cut connection, which an app would read as
// a fault. A request that never ends holds the stop for two seconds, no longer.

import fs from 'node:fs'
import net from 'node:net'
import { expect, test } from 'vitest'
import WebSocket from 'ws'
import { LOGIN, pairedDevice, startTestHub, waitFor } from './helpers.ts'

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

// A request to the owner's update setting whose body arrives in two parts: the hub has the first
// and waits for the rest.
async function halfSent(port: number, owner: { origin: string; cookie: string | null }) {
  const body = JSON.stringify({ mode: 'notify' })
  const socket = net.connect(port, '127.0.0.1')
  await new Promise((resolve) => socket.once('connect', resolve))
  let answer = ''
  socket.on('data', (chunk) => (answer += String(chunk)))
  const ended = new Promise<string>((resolve) => socket.once('close', () => resolve(answer)))
  socket.on('error', () => {})
  socket.write(`PUT /client/hub/update HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nOrigin: ${owner.origin}\r\nCookie: ${owner.cookie}\r\nTailscale-User-Login: ${LOGIN}\r\nContent-Type: application/json\r\nContent-Length: ${Buffer.byteLength(body)}\r\n\r\n${body.slice(0, 6)}`)
  await sleep(150)
  return { rest: () => socket.write(body.slice(6)), ended, end: () => socket.destroy() }
}

test('a stop answers the request that was in flight and tells each device it is closing', async () => {
  const t = await startTestHub()
  try {
    const owner = await pairedDevice(t.hub, 'owner-laptop')
    const frames: Array<{ t: string }> = []
    const device = new WebSocket(`ws://127.0.0.1:${t.hub.port}/client/events`, { headers: { origin: owner.origin, cookie: owner.cookie!, 'tailscale-user-login': LOGIN } })
    device.on('message', (raw) => frames.push(JSON.parse(String(raw))))
    await waitFor(() => frames.some((f) => f.t === 'HELLO'))
    const closed = new Promise<{ code: number; reason: string }>((resolve) => device.once('close', (code, reason) => resolve({ code, reason: String(reason) })))
    const request = await halfSent(t.hub.port, owner)

    const stopped = t.hub.stop()
    await sleep(200)
    request.rest()
    // Answered, not cut: the setting was taken and the answer says so.
    expect(await request.ended).toMatch(/^HTTP\/1\.1 200 [\s\S]*"mode":"notify"/)
    // 1001, going away: a clean close, with the reason.
    expect(await closed).toEqual({ code: 1001, reason: 'hub restarting' })
    // With nothing left in flight the stop does not sit out its two seconds. (Counted on the
    // monotonic clock, here and below: a time sync can set the wall clock forward under a test.)
    const started = performance.now()
    await stopped
    expect(performance.now() - started).toBeLessThan(1_500)
  } finally {
    fs.rmSync(t.paths.root, { recursive: true, force: true })
  }
})

test('a request that never ends holds a stop for two seconds, no longer', async () => {
  const t = await startTestHub()
  try {
    const owner = await pairedDevice(t.hub, 'owner-laptop')
    const request = await halfSent(t.hub.port, owner)
    const started = performance.now()
    await t.hub.stop()
    const took = performance.now() - started
    // It waited for the request, and gave up on it: well inside the five seconds after which the
    // command that runs the hub exits anyway (the bound is loose for a loaded machine).
    expect(took).toBeGreaterThanOrEqual(1_900)
    expect(took).toBeLessThan(4_800)
    expect(await request.ended).toBe('')
    request.end()
  } finally {
    fs.rmSync(t.paths.root, { recursive: true, force: true })
  }
})
