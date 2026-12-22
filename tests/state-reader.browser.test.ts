import { expect, test, vi } from 'vitest'
import { StateReader } from '../web/src/state-reader.ts'
import { behaviour, startFold } from './fold-kit.ts'

test('a resume uses the original read, not live edits, and never joins snapshots across sign-ins', async () => {
  const reader = new StateReader()
  const ids = { me: { id: 'owner' }, bot: { id: 'hub' }, device: { id: 'this', name: 'Phone' } }
  const initial = await reader.read(false, async () => ({ ...ids, checkpoint: { id: 'one' }, read: { a: '1' }, output: { private: true } }))
  // As the store does: another value in its own object, nothing written into one it was given.
  initial.read = { ...initial.read, a: '2' }
  const resumed = await reader.read(true, async base => ({ ...ids, checkpoint: { id: 'two', base, reuse: ['read'] } }))
  expect(resumed.read).toEqual({ a: '1' })
  expect(resumed.output).toBeUndefined()
  const asks: string[] = []
  const member = await reader.read(true, async base => {
    asks.push(base)
    const identity = { ...ids, me: { id: 'member' } }
    return base === 'v2' ? { ...identity, read: {} } : { ...identity, checkpoint: { id: 'bad', base, reuse: ['read'] } }
  })
  expect(asks).toEqual(['two', 'v2'])
  expect(member.read).toEqual({})
})

test('an overlapping read cannot lend changed lists to another response; broken ranges trigger a full read', async () => {
  const reader = new StateReader()
  const ids = { me: { id: 'owner' }, bot: { id: 'hub' }, device: { id: 'phone', name: 'Phone' } }
  const threads = [{ id: 'first', type: 11, name: 'original' }]
  await reader.read(false, async () => ({ ...ids, threads, checkpoint: { id: 'one' } }))
  const replay = (base: string) => ({ ...ids, checkpoint: { id: 'next', base, reuse: [], rows: { threads: [{ id: 'new', type: 11 }, [0, 1]] } } })
  const earlier = reader.read(true, async base => replay(base))
  let release!: () => void
  const later = reader.read(true, async base => {
    await new Promise<void>(resolve => { release = resolve })
    return replay(base)
  })
  const first = await earlier
  first.threads = first.threads.map(row => ({ ...row, name: 'modified by the store' }))
  release()
  expect((await later).threads).toEqual([{ id: 'new', type: 11 }, ...threads])
  const asks: string[] = []
  const fresh = await reader.read(true, async base => {
    asks.push(base)
    return base === 'v2' ? { ...ids, threads: [] } : { ...ids, checkpoint: { id: 'bad', base, reuse: [], rows: { threads: [[0, 3]] } } }
  })
  expect(asks).toEqual(['next', 'v2'])
  expect(fresh.threads).toEqual([])
})

test('a resume while the first whole read is on its way asks only for what changed since; a dead first read does not hold it', async () => {
  vi.useFakeTimers()
  try {
    const ids = { me: { id: 'owner' }, bot: { id: 'hub' }, device: { id: 'phone', name: 'Phone' } }
    const start = () => {
      const reader = new StateReader(), asks: string[] = []
      let begin!: () => void, finish!: () => void, fail!: (e: Error) => void
      const first = reader.read(false, (since, began) => {
        asks.push(since)
        begin = began
        return new Promise((resolve, reject) => { finish = () => resolve({ ...ids, threads: [], checkpoint: { id: 'one' } }); fail = reject })
      })
      first.catch(() => {})
      const second = reader.read(true, async (since) => {
        asks.push(since)
        return since === 'v2' ? { ...ids, threads: [] } : { ...ids, checkpoint: { id: 'two', base: since, reuse: ['threads'] } }
      })
      return { asks, first, second, begin: () => begin(), finish: () => finish(), fail: () => fail(new Error('lost')) }
    }
    const slow = start()
    slow.begin()
    await vi.advanceTimersByTimeAsync(8_000)
    expect(slow.asks).toEqual(['v2'])
    slow.finish()
    await vi.advanceTimersByTimeAsync(10)
    expect((await slow.second).threads).toEqual([])
    expect(slow.asks).toEqual(['v2', 'one'])

    // Its line is dead: no answer begins.
    const dead = start()
    await vi.advanceTimersByTimeAsync(2_100)
    await dead.second
    expect(dead.asks).toEqual(['v2', 'v2'])

    // It stalls part of the way through.
    const stalled = start()
    stalled.begin()
    await vi.advanceTimersByTimeAsync(10_100)
    await stalled.second
    expect(stalled.asks).toEqual(['v2', 'v2'])

    const failed = start()
    failed.fail()
    await vi.advanceTimersByTimeAsync(10)
    await failed.second
    expect(failed.asks).toEqual(['v2', 'v2'])
  } finally { vi.useRealTimers() }
})

test.skipIf(!behaviour)('a dropped event on an open connection repairs the missed message without duplicating its neighbour', async () => {
  const f = await startFold()
  try {
    const p = await f.page()
    let lost = false, connections = 0
    await p.routeWebSocket('**/client/events', client => {
      connections++
      const server = client.connectToServer()
      server.onMessage(raw => {
        const frame = JSON.parse(String(raw))
        if (frame.t === 'MESSAGE_CREATE' && frame.d.content === 'Lost between the shell and the page') {
          lost = true
          return
        }
        client.send(raw)
      })
    })
    const channel = f.demo.website
    await f.go(p, `#/c/${channel.id}`)
    await p.locator('.composer textarea').first().waitFor()
    await expect.poll(() => connections).toBe(1)
    const earlier = await channel.send('Before the missed frame')
    await p.locator(`#m-${earlier.id}`).waitFor({ state: 'attached' })
    const repair = p.waitForRequest(r => lost && r.url().endsWith('/client/state') && Boolean(r.headers()['x-vocorum-state']?.startsWith('v2-')), { timeout: 10_000 })
    const missed = await channel.send('Lost between the shell and the page')
    await expect.poll(() => lost).toBe(true)
    const next = await channel.send('The next event')
    await repair
    await p.locator(`#m-${next.id}`).waitFor({ state: 'attached', timeout: 10_000 })
    await p.locator(`#m-${missed.id}`).waitFor({ state: 'attached', timeout: 10_000 })
    expect(await p.locator(`#m-${next.id}`).count()).toBe(1)
    expect(connections).toBe(1)
  } finally { await f.stop() }
}, 60_000)

test.skipIf(!behaviour)('a gap refresh cannot resurrect a finished run when its busy overview arrives late', async () => {
  const f = await startFold()
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  try {
    const p = await f.page()
    const { id } = f.demo.thread
    const activity = f.hub.sessions.activity
    const epoch = activity.hello('workstation')
    const report = (seq: number, running: boolean) => activity.report('workstation', { epoch, seq, threads: [{ id, running, workers: false, waiting: false }] })
    let lost = false, dropEnd = false, missedEnd = false
    await p.routeWebSocket('**/client/events', client => {
      const server = client.connectToServer()
      server.onMessage(raw => {
        const { t, d } = JSON.parse(String(raw))
        if (t === 'DROP_ONCE') { lost = true; return }
        if (dropEnd && t === 'SESSION_STATE' && d.id === id && d.activity?.working === false) {
          missedEnd = true
          return
        }
        client.send(raw)
      })
    })
    await f.go(p, `#/c/${id}`)
    await p.locator('.composer textarea').first().waitFor()
    const line = p.locator('.footer .working-dots')
    report(1, true)
    await line.waitFor()
    let held = false
    await p.route('**/client/overview', async route => {
      const response = await route.fetch()
      const { sessions } = await response.json()
      held = sessions.some((s: { id: string; activity?: { working: boolean } }) => s.id === id && s.activity?.working)
      await gate
      await route.fulfill({ response })
    }, { times: 1 })
    f.hub.events.send('DROP_ONCE', {})
    await expect.poll(() => lost).toBe(true)
    f.hub.events.send('AFTER_GAP', {})
    await expect.poll(() => held).toBe(true)
    report(2, false)
    await line.waitFor({ state: 'detached' })
    const landed = p.waitForResponse(r => r.url().endsWith('/client/overview'))
    release()
    await (await landed).finished()
    await p.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))))
    expect(await line.count()).toBe(0)
    // Conversely, lose the end itself. The next frame must repair the line
    // from the hub's current state, even with the original socket still open.
    report(3, true)
    await line.waitFor()
    dropEnd = true
    report(4, false)
    await expect.poll(() => missedEnd).toBe(true)
    f.hub.events.send('AFTER_GAP', {})
    await line.waitFor({ state: 'detached', timeout: 10_000 })
  } finally { release(); await f.stop() }
}, 60_000)

test.skipIf(!behaviour)('the app resumes after a lost connection with a smaller response and still sees the missed message', async () => {
  const f = await startFold()
  try {
    const p = await f.page()
    let cut!: () => Promise<void>, resume!: () => void
    let gate = Promise.resolve()
    await p.routeWebSocket('**/client/events', async client => {
      await gate
      const server = client.connectToServer()
      cut = async () => { await Promise.all([client.close(), server.close()]) }
    })
    const channel = f.demo.website
    await f.go(p, `#/c/${channel.id}`)
    await p.locator('.composer textarea').first().waitFor()
    await expect.poll(() => Boolean(cut)).toBe(true)
    gate = new Promise<void>(resolve => { resume = resolve })
    await cut()
    await expect.poll(() => f.hub.events.connections().length).toBe(0)
    const m = await channel.send('While the connection was away')
    const next = p.waitForResponse(r => r.url().endsWith('/client/state') && Boolean(r.request().headers()['x-vocorum-state']?.startsWith('v2-')))
    resume()
    const response = await next
    const delta = await response.json()
    expect(delta.checkpoint.base).toBe(response.request().headers()['x-vocorum-state'])
    expect(delta.checkpoint.reuse).toContain('members')
    const full = await p.evaluate(() => fetch('/client/state').then(r => r.text()))
    expect((await response.body()).length).toBeLessThan(Buffer.byteLength(full))
    await p.locator(`#m-${m.id}`).waitFor({ state: 'attached' })
    expect(await p.locator(`#m-${m.id}`).count()).toBe(1)
  } finally { await f.stop() }
}, 60_000)
