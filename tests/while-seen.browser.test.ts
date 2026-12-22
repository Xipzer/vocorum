// Machines in a window that is hidden asks nothing of the machines: the hub tells them to stop
// measuring 30 seconds after the last look (src/machine-live.ts), so a menu left open behind other
// windows must not look. Back in front it reads at once and goes on.
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { openDashboardTab } from './dashboard-tab.ts'
import { behaviour, ready, startFold, type Fold } from './fold-kit.ts'
import { NO_CHAT } from './helpers.ts'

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

for (const [tab, path] of [['Stats', /^\/client\/machines\/live$/], ['Logs', /^\/client\/machines\/[^/]+\/log$/]] as const) test.skipIf(!behaviour)(`${tab} in a hidden window stops reading, and reads at once when it is back`, async () => {
  const p = await f.page('desktop', {})
  let asked = 0
  p.on('request', (r) => { if (path.test(new URL(r.url()).pathname)) asked++ })
  await f.go(p, NO_CHAT)
  await openDashboardTab(p, tab)
  await expect.poll(() => asked).toBeGreaterThan(0)
  // In front: again within the ten seconds.
  asked = 0
  await expect.poll(() => asked, { timeout: 12_000 }).toBeGreaterThan(0)
  await show(p, 'hidden')
  asked = 0
  await p.waitForTimeout(21_000)
  expect(asked).toBe(0)
  await show(p, 'visible')
  await expect.poll(() => asked, { timeout: 2000 }).toBe(1)
  await expect.poll(() => asked, { timeout: 12_000 }).toBe(2)
  await p.context().close()
}, 90_000)
