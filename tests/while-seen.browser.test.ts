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
  await p.locator('.db-log').scrollIntoViewIfNeeded()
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

test.skipIf(!behaviour)('the log at the foot of the Dashboard is read only while it is on the screen', async () => {
  const p = await f.page('phone', {})
  await p.clock.install()
  let asked = 0
  p.on('request', (r) => { if (/^\/client\/machines\/[^/]+\/log$/.test(new URL(r.url()).pathname)) asked++ })
  await f.go(p, '#/overview')
  const log = p.locator('.db-log')
  await log.waitFor({ state: 'attached' })
  // The page is longer than the screen and its foot stands further down than it reads ahead.
  await p.locator('.db-main').evaluate((el) => { el.style.minHeight = '3000px' })
  await p.waitForTimeout(500)
  asked = 0
  await p.clock.runFor(31_000)
  expect(asked).toBe(0)
  await log.scrollIntoViewIfNeeded()
  await expect.poll(() => asked).toBe(1)
  await p.clock.runFor(10_100)
  await expect.poll(() => asked).toBe(2)
  await p.locator('.db-hero').scrollIntoViewIfNeeded()
  await p.waitForTimeout(300)
  await p.clock.runFor(31_000)
  expect(asked).toBe(2)
  // Still there when he comes back, and read again at once.
  await log.scrollIntoViewIfNeeded()
  await expect.poll(() => asked).toBe(3)
  await p.context().close()
}, 60_000)
