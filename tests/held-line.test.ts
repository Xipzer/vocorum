// A line begins with the state that is read for it: what happens until the page has it open comes behind its greeting.
import WebSocket from 'ws'
import { afterAll, beforeAll, beforeEach, expect, test, vi } from 'vitest'
import { HeldLine, isHeld } from '../src/held-line.ts'
import { LOGIN, pairedDevice, startTestHub, waitFor, type TestDevice } from './helpers.ts'

let t: Awaited<ReturnType<typeof startTestHub>>, device: TestDevice, general: string
beforeAll(async () => {
  t = await startTestHub({ extensions: [] })
  device = await pairedDevice(t.hub)
  general = (await device.json('/client/state')).channels.find((c: { type: number }) => c.type === 0).id
}, 60_000)
afterAll(() => t?.cleanup())
beforeEach(async () => {
  for (const socket of [...t.hub.events['sockets'].keys()]) socket.terminate()
  await waitFor(() => t.hub.events['sockets'].size === 0)
})

const state = (name: string, who = device) => who.json<{ lines?: Record<string, number> }>('/client/state', { headers: { 'x-vocorum-line': name } })
const say = (content: string) => device.json<{ id: string }>(`/client/channels/${general}/messages`, { method: 'POST', json: { content } })
const kept = () => [...t.hub.events['sockets']].flatMap(([socket]) => (isHeld(socket) ? [socket.name] : []))
async function open(who = device, name?: string) {
  const frames: { t: string; s?: number; d: any }[] = []
  const socket = new WebSocket(`ws://127.0.0.1:${t.hub.port}/client/events`, name ? [name] : [], { headers: { origin: who.origin, cookie: who.cookie!, 'tailscale-user-login': LOGIN } })
  socket.on('message', (raw) => frames.push(JSON.parse(String(raw))))
  await waitFor(() => frames.some((f) => f.t === 'HELLO'))
  return { frames, hello: frames.find((f) => f.t === 'HELLO')!, send: (d: object) => socket.send(JSON.stringify(d)), close: () => socket.close() }
}

test('what is said between the state and the line comes behind the greeting, in its order and once', async () => {
  expect(Object.keys((await state('page-one')).lines!)).toEqual(['page-one'])
  const between = await say('Between the two')
  const line = await open(device, 'page-one'), after = await say('After it')
  const said = () => line.frames.filter((f) => f.t === 'MESSAGE_CREATE').map((f) => f.d.id)
  await waitFor(() => said().includes(after.id))
  expect(said()).toEqual([between.id, after.id])
  const numbered = line.frames.filter((f) => f.s !== undefined)
  expect(numbered.map((f) => f.s)).toEqual(numbered.map((_, i) => i))
  expect(line.hello.d).toMatchObject({ line: 'page-one' })
  expect(line.hello.d.held).toBeGreaterThan(0)
  expect(numbered[line.hello.d.held]!.s).toBe(line.hello.d.held)
  expect(kept()).toEqual([])
  line.close()
})

test('a state read later names the lines that are open, by the number of what was said on them', async () => {
  const line = await open()
  await say('One more')
  await waitFor(() => line.frames.some((f) => f.t === 'MESSAGE_CREATE'))
  const said = Math.max(...line.frames.map((f) => f.s ?? 0)), { lines } = await state('page-later')
  expect(Object.keys(lines!)).toEqual([line.hello.d.line, 'page-later'])
  // Who is there may be said meanwhile.
  expect(lines![line.hello.d.line]).toBeGreaterThanOrEqual(said)
  // One who does not say that he has a line is told of none.
  expect(await device.json('/client/state')).not.toHaveProperty('lines')
  line.close()
})

test('asked for again with its line open since the first time, it is that line', async () => {
  await state('page-again')
  const line = await open(device, 'page-again')
  await say('Told on it')
  await waitFor(() => line.frames.some((f) => f.t === 'MESSAGE_CREATE'))
  const { lines } = await state('page-again')
  expect(Object.keys(lines!)).toEqual(['page-again'])
  expect(lines!['page-again']).toBeGreaterThan(0)
  expect(kept()).toEqual([])
  line.close()
})

test('nobody but the device that asked takes a line over', async () => {
  const other = await pairedDevice(t.hub, 'other')
  await state('page-two')
  await say('For the first one')
  const line = await open(other, 'page-two')
  expect(line.hello.d.line).not.toBe('page-two')
  expect(line.hello.d.held).toBeUndefined()
  expect(line.frames.some((f) => f.t === 'MESSAGE_CREATE')).toBe(false)
  expect((await state('page-other', other)).lines).not.toHaveProperty('page-two')
  line.close()
  // Another page of the same device: that of the one before is let go.
  await state('page-three')
  expect(kept()).toEqual(['page-other', 'page-three'])
  expect((await open(device, 'page-two')).hello.d.held).toBeUndefined()
})

test('one that nobody opens is let go, and so is one that is sent too much', () => {
  vi.useFakeTimers()
  try {
    const over = vi.fn(), left = new HeldLine('left'), full = new HeldLine('full')
    left.once('close', over)
    full.once('close', over)
    for (let i = 0; i < 1000; i++) full.send('{}')
    expect(over).not.toHaveBeenCalled()
    full.send('{}')
    expect(over).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(10_000)
    expect(over).toHaveBeenCalledTimes(2)
  } finally { vi.useRealTimers() }
})

test('an app whose line is open is told which it is, and a dead one does not stand in the way of the next', async () => {
  const app = await pairedDevice(t.hub, 'app'), dead = await open(app)
  const { lines } = await state('app', app), mark = await waitFor(() => dead.frames.find((f) => f.t === 'LINE'))
  expect(mark.d).toEqual({ line: dead.hello.d.line })
  // Something else may have been said by then.
  expect(lines![dead.hello.d.line]).toBeGreaterThanOrEqual(mark.s!)
  const between = await say('On neither page')
  const next = await open(app)
  await waitFor(() => next.frames.some((f) => f.t === 'MESSAGE_CREATE' && f.d.id === between.id))
  expect(Object.keys(lines!)).toEqual([dead.hello.d.line, next.hello.d.line])
  // The page stands on the line it has: nothing is kept for another.
  await state('app', app)
  expect(kept()).toContain('app')
  next.send({ op: 'focus', d: { channel_id: null, visible: true } })
  await waitFor(() => !kept().includes('app'))
  dead.close()
  next.close()
})

test('what is on its way as the line opens comes once', async () => {
  await state('page-race')
  let go = () => {}, waiting = false
  const gate = new Promise<void>((done) => { go = done })
  // The hub looks whether he may see it, which takes a moment.
  const events = t.hub.events as any, write = events.visible.bind(events)
  events.visible = async (user: string, event: string, ...rest: unknown[]) => { if (event === 'MESSAGE_CREATE') { waiting = true; await gate } return write(user, event, ...rest) }
  const said = say('On its way')
  await waitFor(() => waiting)
  const line = await open(device, 'page-race')
  go()
  const { id } = await said
  await waitFor(() => line.frames.some((f) => f.t === 'MESSAGE_CREATE' && f.d.id === id))
  await new Promise((done) => setTimeout(done, 300))
  events.visible = write
  expect(line.frames.filter((f) => f.t === 'MESSAGE_CREATE' && f.d.id === id)).toHaveLength(1)
  line.close()
})

test('a word that was slow does not come after a newer one, though the line opened between the two', async () => {
  await state('page-slow')
  const go = Promise.withResolvers<void>(), events = t.hub.events as any, allowed = events.allowed.bind(events)
  let asked = 0
  events.allowed = async (...args: unknown[]) => { if (++asked === 1) await go.promise; return allowed(...args) }
  const job = (value: number) => t.hub.events.send('THREAD_JOB', { thread_id: general, job: { id: 'chart', thread_id: general, value } }, { channelId: general, history: true })
  try {
    job(1)
    await waitFor(() => asked === 1)
    const line = await open(device, 'page-slow'), heard = () => line.frames.filter((f) => f.t === 'THREAD_JOB').map((f) => f.d.job.value)
    job(2)
    await waitFor(() => heard().length > 0)
    go.resolve()
    await new Promise((done) => setTimeout(done, 300))
    expect(heard()).toEqual([2])
    line.close()
  } finally { events.allowed = allowed }
})
