// A Dashboard whose window is hidden asks nothing of the machines: the hub tells them to stop
// measuring 30 seconds after the last look (src/machine-live.ts), so a page left open behind other
// windows must not look. Back in front it reads at once and goes on.
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { behaviour, ready, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => {
  if (!ready) return
  f = await startFold()
}, 120_000)
afterAll(async () => { if (f) await f.stop() })

const show = (p: Page, state: 'hidden' | 'visible') => p.evaluate((value) => {
  Object.defineProperty(document, 'visibilityState', { get: () => value, configurable: true })
  Object.defineProperty(document, 'hidden', { get: () => value === 'hidden', configurable: true })
  document.dispatchEvent(new Event('visibilitychange'))
}, state)

test.skipIf(!behaviour)('a hidden Dashboard stops reading live numbers and the log, and reads both at once when it is back', async () => {
  const p = await f.page('desktop', {})
  const asked = { live: 0, log: 0 }
  p.on('request', (r) => {
    const { pathname } = new URL(r.url())
    if (pathname === '/client/machines/live') asked.live++
    else if (/^\/client\/machines\/[^/]+\/log$/.test(pathname)) asked.log++
  })
  await f.go(p, '#/overview')
  await expect.poll(() => Math.min(asked.live, asked.log)).toBeGreaterThan(0)
  // In front: again within the ten seconds.
  asked.live = asked.log = 0
  await expect.poll(() => Math.min(asked.live, asked.log), { timeout: 12_000 }).toBeGreaterThan(0)
  await show(p, 'hidden')
  asked.live = asked.log = 0
  await p.waitForTimeout(21_000)
  expect(asked).toEqual({ live: 0, log: 0 })
  await show(p, 'visible')
  await expect.poll(() => ({ ...asked }), { timeout: 2000 }).toEqual({ live: 1, log: 1 })
  await expect.poll(() => Math.min(asked.live, asked.log), { timeout: 12_000 }).toBe(2)
  await p.context().close()
}, 90_000)
