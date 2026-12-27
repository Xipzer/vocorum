import { test, expect } from 'vitest'
import { behaviour, startFold } from './fold-kit.ts'
import { pairedDevice } from './helpers.ts'

test.skipIf(!behaviour)('plain reload keeps telemetry teardown free of page errors', async () => {
  const f = await startFold()
  await f.hub.telemetry.set(true)
  const p = await f.page('desktop', { theme: 'dark' })
  try {
    await pairedDevice(f.hub, 'reader')
    const thread = await f.demo.kimaki.threads.create({ name: 'Check plain' })
    const m = await thread.send('Ready for a drawing')
    const errors: Error[] = []
    p.on('pageerror', e => errors.push(e))
    const shown = p.locator(`#m-${m.id}`)
    await f.go(p, `#/c/${thread.id}`)
    await shown.waitFor()
    expect(await p.locator('html').getAttribute('data-recording')).toBe('on')
    await p.reload()
    await shown.waitFor()
    expect(await shown.innerText()).toContain('Ready for a drawing')
    expect(errors).toEqual([])
  } finally { await p.context().close(); await f.stop() }
}, 60_000)

test.skipIf(!behaviour)('lifecycle flushes keep their responses: abort, two refusals and recovery', async () => {
  const f = await startFold()
  await f.hub.telemetry.set(true)
  const p = await f.page('desktop')
  try {
    const errors: Error[] = []
    p.on('pageerror', e => errors.push(e))
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    const mark = () => p.locator('html').getAttribute('data-recording')
    await expect.poll(mark).toBe('on')
    // Observe the application's own fetch without handling its promise.
    await p.evaluate(() => {
      const fetch = window.fetch
      const modes: boolean[] = []
      Object.assign(window, { telemetryModes: modes })
      window.fetch = function (...args) {
        if (args[0] === '/client/telemetry') modes.push(args[1]?.keepalive === true)
        return fetch.apply(this, args)
      }
    })
    let count = 0
    await p.route('**/client/telemetry', async r => {
      count++
      if (count === 1) return r.abort('failed')
      if (count <= 3) return r.fulfill({ status: 500, json: { error: 'Synthetic refusal' } })
      return r.continue()
    })
    for (const [index, expected] of ['on', 'on', 'failed', 'on'].entries()) {
      const done = index === 0
        ? p.waitForEvent('requestfailed', req => req.url().endsWith('/client/telemetry'))
        : p.waitForEvent('requestfinished', req => req.url().endsWith('/client/telemetry'))
      await p.evaluate(step => {
        if (step === 1) {
          Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' })
          document.dispatchEvent(new Event('visibilitychange'))
          Reflect.deleteProperty(document, 'visibilityState')
        } else {
          window.dispatchEvent(new Event('online'))
          window.dispatchEvent(new Event('pagehide'))
        }
      }, index)
      await done
      await p.evaluate(() => new Promise<void>(ok => requestAnimationFrame(() => requestAnimationFrame(() => ok()))))
      await expect.poll(mark).toBe(expected)
      expect(count).toBe(index + 1)
    }
    // A normal foreground batch does not consume the keepalive budget.
    const next = p.waitForResponse('**/client/telemetry')
    await p.evaluate(() => { for (let i = 0; i < 200; i++) window.dispatchEvent(new Event('online')) })
    expect((await next).ok()).toBe(true)
    expect(await p.evaluate(() => (window as unknown as { telemetryModes: boolean[] }).telemetryModes)).toEqual([true, true, true, true, false])
    expect(errors).toEqual([])
  } finally { await p.context().close(); await f.stop() }
}, 60_000)
