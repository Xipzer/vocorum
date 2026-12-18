import WebSocket from 'ws'
import { expect, test } from 'vitest'
import { LOGIN, pairedDevice, startTestHub, waitFor } from './helpers.ts'
import { eventSequence } from '../web/src/event-sequence.ts'

test('a gap refreshes state once, a duplicate has no effects and a shell can join midstream', () => {
  let refreshes = 0
  const accept = eventSequence(() => { refreshes++ })
  const message = (s?: number) => accept({ t: 'MESSAGE_CREATE', s })
  expect(accept({ t: 'HELLO', s: 0 })).toBe(true)
  expect([message(1), message(1), message(3), message(3), message(4)]).toEqual([true, false, true, false, true])
  expect(refreshes).toBe(1)
  expect(accept({ t: 'HUB_RESTARTING' })).toBe(true)
  accept({ t: 'HELLO', s: 0 })
  expect(message(1)).toBe(true)
  accept({ t: 'HELLO' })
  expect(message()).toBe(true)
  expect(message(300)).toBe(true)
  expect(refreshes).toBe(1)
  expect(message(302)).toBe(true)
  expect(refreshes).toBe(2)
})

test('only delivered events take a number; each window starts fresh and the restart notice is out of band', async () => {
  const t = await startTestHub({ extensions: [] })
  const { hub } = t
  const sockets: WebSocket[] = []
  try {
    const device = await pairedDevice(hub)
    const { channels } = await device.json('/client/state')
    const id = channels.find((c: { type: number }) => c.type === 0).id
    const open = async () => {
      const frames: { t: string; s?: number; d: { id?: string } }[] = []
      const socket = new WebSocket(`ws://127.0.0.1:${hub.port}/client/events`, { headers: { origin: device.origin, cookie: device.cookie!, 'tailscale-user-login': LOGIN } })
      sockets.push(socket)
      socket.on('message', raw => frames.push(JSON.parse(String(raw))))
      await waitFor(() => frames.some(f => f.t === 'HELLO'))
      return { frames, socket }
    }
    const first = await open()
    first.socket.send(JSON.stringify({ op: 'focus', d: { live: [id], takes: ['test-route'] } }))
    await waitFor(() => first.frames.some(f => f.t === 'THREAD_LIVE'))
    const second = await open()
    hub.events.send('HIDDEN', {}, { userId: 'someone-else' })
    hub.events.send('FIRST_ONLY', {}, { takes: 'test-route' })
    const m = await device.json(`/client/channels/${id}/messages`, { method: 'POST', json: { content: 'A shared message' } })
    for (const { frames } of [first, second]) await waitFor(() => frames.some(f => f.t === 'MESSAGE_CREATE' && f.d.id === m.id))
    expect(first.frames.some(f => f.t === 'FIRST_ONLY')).toBe(true)
    expect(second.frames.some(f => f.t === 'FIRST_ONLY')).toBe(false)
    await hub.stop()
    for (const { frames } of [first, second]) {
      expect(frames.some(f => f.t === 'HIDDEN')).toBe(false)
      expect(frames[0]?.t).toBe('HELLO')
      expect(frames.find(f => f.t === 'HUB_RESTARTING')).toBeDefined()
      expect(frames.find(f => f.t === 'HUB_RESTARTING')?.s).toBeUndefined()
      const ordinary = frames.filter(f => f.t !== 'HUB_RESTARTING')
      expect(ordinary.map(f => f.s)).toEqual(ordinary.map((_, i) => i))
    }
  } finally {
    for (const socket of sockets) socket.terminate()
    await t.cleanup()
  }
})
