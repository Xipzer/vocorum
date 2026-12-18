// A planned stop of the hub (an update, a deploy, a restart) is said to every app before its socket
// closes, so the app can show that the hub is restarting instead of "Can't reach the hub" (film 1,
// X129: an automatic update restarted the hub while he had a thread open; the app saw only a lost
// socket). A hub that dies says nothing, and the app keeps its alarm for that.
import WebSocket from 'ws'
import { afterEach, expect, test } from 'vitest'
import { LOGIN, pairedDevice, startTestHub, waitFor } from './helpers.ts'

let t: Awaited<ReturnType<typeof startTestHub>> | undefined

afterEach(async () => {
  if (t) await t.cleanup()
  t = undefined
})

async function listen(hub: NonNullable<typeof t>['hub']) {
  const owner = await pairedDevice(hub)
  const frames: Array<{ t: string; d: Record<string, unknown> }> = []
  const socket = new WebSocket(`ws://127.0.0.1:${hub.port}/client/events`, { headers: { origin: owner.origin, cookie: owner.cookie!, 'tailscale-user-login': LOGIN } })
  const closed = new Promise<{ code: number; at: number }>((resolve) => socket.on('close', (code) => resolve({ code, at: frames.length })))
  socket.on('message', (raw) => frames.push(JSON.parse(String(raw))))
  await waitFor(() => frames.some((f) => f.t === 'HELLO'))
  return { frames, closed }
}

test('a planned stop says HUB_RESTARTING to every app, then closes its socket', async () => {
  t = await startTestHub({ extensions: [] })
  const { frames, closed } = await listen(t.hub)
  await t.hub.stop()
  const close = await closed
  const notice = frames.findIndex((f) => f.t === 'HUB_RESTARTING')
  expect(notice).toBeGreaterThan(-1)
  expect(notice).toBeLessThan(close.at)
  expect(frames[notice]!.d).toEqual({ update: false })
  expect(close.code).toBe(1001)
})

test('during an update the notice says so', async () => {
  t = await startTestHub({ extensions: [] })
  const { frames } = await listen(t.hub)
  t.hub.updates.installing = () => true
  await t.hub.stop()
  expect(frames.find((f) => f.t === 'HUB_RESTARTING')?.d).toEqual({ update: true })
})
