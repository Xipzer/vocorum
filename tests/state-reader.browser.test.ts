import { expect, test } from 'vitest'
import { StateReader } from '../web/src/state-reader.ts'
import { behaviour, startFold } from './fold-kit.ts'

test('a resume uses the original read, not live edits, and never joins snapshots across sign-ins', async () => {
  const reader = new StateReader()
  const ids = { me: { id: 'owner' }, bot: { id: 'hub' }, device: { id: 'this', name: 'Phone' } }
  const initial = await reader.read(false, async () => ({ ...ids, checkpoint: { id: 'one' }, read: { a: '1' }, output: { private: true } }))
  initial.read.a = '2'
  const resumed = await reader.read(true, async base => ({ ...ids, checkpoint: { id: 'two', base, reuse: ['read'] } }))
  expect(resumed.read).toEqual({ a: '1' })
  expect(resumed.output).toBeUndefined()
  const asks: string[] = []
  const member = await reader.read(true, async base => {
    asks.push(base)
    const identity = { ...ids, me: { id: 'member' } }
    return base === 'v1' ? { ...identity, read: {} } : { ...identity, checkpoint: { id: 'bad', base, reuse: ['read'] } }
  })
  expect(asks).toEqual(['two', 'v1'])
  expect(member.read).toEqual({})
})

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
    const next = p.waitForResponse(r => r.url().endsWith('/client/state') && Boolean(r.request().headers()['x-vocorum-state']?.startsWith('v1-')))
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
