// The same in the page: a file whose upload the hub never answers goes again by itself, and its message with it.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  await f.hub.telemetry.set(false)
}, 60_000)
afterAll(async () => { if (f) await f.stop() })
const text = (name: string) => ({ name, mimeType: 'text/plain', buffer: Buffer.from('words') })

test.skipIf(!behaviour)('a message sent while its upload is never answered goes by itself, once, with its file', async () => {
  const p = await f.page('phone'), site = f.demo.website.id
  try {
    await p.clock.install()
    let uploads = 0
    await p.route('**/client/uploads', (r) => (uploads++ ? r.fallback() : undefined))
    // Its connection stays: on this fast clock the hub's pulse would be missed, and a hub that is back ends the upload sooner.
    await p.routeWebSocket('**/client/events', (client) => {
      const hub = client.connectToServer()
      client.onMessage((m) => hub.send(m))
      hub.onMessage((m) => {
        const frame = JSON.parse(String(m)) as { t: string; d: Record<string, unknown> }
        if (frame.t === 'HELLO') delete frame.d['pulse']
        if (frame.t !== 'PULSE') client.send(JSON.stringify(frame))
      })
    })
    await f.go(p, `#/c/${site}`)
    const box = p.locator('.composer textarea')
    await p.locator('.composer input[type=file]').setInputFiles(text('stuck.txt'))
    await box.fill('zz-stuck caption')
    await box.press('Enter')
    await expect.poll(() => uploads).toBe(1)
    // Two minutes after its last byte it counts as not reached, and goes again three seconds later. Second by
    // second, on a clock that stands still in between: else it has gone again before the test has looked.
    await p.clock.pauseAt(await p.evaluate(() => Date.now()) + 1_000)
    await p.clock.runFor(100_000)
    const row = p.locator('.messages .message', { hasText: 'zz-stuck caption' }), state = row.locator('.upload-state')
    expect(await state.textContent()).toContain('Uploading')
    await expect.poll(async () => { await p.clock.runFor(1_000); return state.textContent() }).toContain('Waiting for connection')
    expect(uploads).toBe(1)
    await p.clock.runFor(6_000)
    await expect.poll(() => box.inputValue()).toBe('')
    await expect.poll(() => state.count()).toBe(0)
    expect(await row.count()).toBe(1)
    expect(await row.locator('text=stuck.txt').count()).toBeGreaterThan(0)
    expect(uploads).toBe(2)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('a file taken out of the box is not sent to its end', async () => {
  const p = await f.page('phone'), site = f.demo.website.id
  try {
    const ended: string[] = []
    p.on('requestfailed', (r) => { if (r.url().endsWith('/client/uploads')) ended.push(r.method()) })
    await p.route('**/client/uploads', () => {})
    await f.go(p, `#/c/${site}`)
    await p.locator('.composer input[type=file]').setInputFiles(text('gone.txt'))
    await p.locator('.upload-thumb.busy').waitFor()
    await p.getByRole('button', { name: 'Remove gone.txt' }).tap()
    await expect.poll(() => ended).toEqual(['POST'])
  } finally { await p.context().close() }
}, 60_000)
