// One service opened in Machines says which it is and has a way back: Back, or Services pressed again.
// The list is then where it was left. The tab above names only the list, not what was opened from it.
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { openDashboardTab } from './dashboard-tab.ts'
import { behaviour, ready, startFold, still, stills, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (ready) f = await startFold() }, 120_000)
afterAll(async () => { if (f) await f.stop() })

const LONG = 'nightly-inventory-export-and-reconciliation-worker-for-every-warehouse'
const since = new Date(Date.now() - 3 * 3_600_000).toISOString()
const unit = (name: string) => ({ unit: `${name}.service`, kind: 'service', description: `${name} on :8787`, status: 'running', sub: 'running', pid: 41, since, restarts: 0, enabled: true, transient: false, version: 'a41f9c2', next: null, threads: [], timer: null, runs: null })
const services = [...Array.from({ length: 40 }, (_, i) => unit(`shop-worker-${String(i).padStart(2, '0')}`)), unit(LONG)]

async function open(size: 'desktop' | 'phone', theme = 'vocorum') {
  const p = await f.page(size, { theme })
  await p.route('**/client/services', (r) => r.fulfill({ json: { available: true, services } }))
  await p.route('**/client/services/*/events*', (r) => r.fulfill({ json: { events: [{ unit: decodeURIComponent(new URL(r.request().url()).pathname.split('/')[3]!), at: Date.parse(since), kind: 'restarted', detail: null }] } }))
  await f.go(p, `#/c/${f.demo.kimaki.id}`)
  if (size === 'phone') await p.locator('.chat-header .menu').first().tap()
  await openDashboardTab(p, 'Services', size === 'phone')
  await panel(p).locator('.service-row').first().waitFor()
  return p
}
const panel = (p: Page) => p.locator('.machines-panel')
const row = (p: Page, name: string) => panel(p).locator('.service-row').filter({ hasText: name }).first()
const press = (p: Page, size: string, on: ReturnType<Page['locator']>) => (size === 'phone' ? on.tap() : on.click())

for (const size of ['desktop', 'phone'] as const) test.skipIf(!behaviour)(`an opened service has its name and a way back, ${size}`, async () => {
  const p = await open(size)
  try {
    const it = row(p, 'shop-worker-31'), back = panel(p).getByRole('button', { name: 'All services' }), detail = panel(p).locator('.service-detail')
    await it.scrollIntoViewIfNeeded()
    const top = (await it.boundingBox())!.y
    await press(p, size, it)
    await detail.waitFor()
    const name = panel(p).getByText('shop-worker-31', { exact: true })
    await name.waitFor()
    expect(await name.count()).toBe(1)
    expect(await panel(p).locator('.service-counts').isVisible()).toBe(false)
    // On screen, under the tabs and over the page, and a finger can take it.
    const [b, n, d, tabs] = await Promise.all([back, name, detail, panel(p).getByRole('tablist').first()].map(async (l) => (await l.boundingBox())!))
    expect(b!.y).toBeGreaterThanOrEqual(tabs!.y + tabs!.height)
    expect(Math.max(b!.y + b!.height, n!.y + n!.height)).toBeLessThanOrEqual(d!.y + 1)
    // The arrow stands where the page's words start.
    const start = await detail.locator('.service-desc').evaluate((el) => { const r = document.createRange(); r.selectNodeContents(el); return r.getBoundingClientRect().left })
    const arrow = await back.locator('svg').evaluate((el) => (el.querySelector('path, polyline') ?? el).getBoundingClientRect().left)
    expect(Math.abs(arrow - start)).toBeLessThanOrEqual(2)
    expect(Math.min(b!.width, b!.height)).toBeGreaterThanOrEqual(size === 'phone' ? 32 : 24)
    expect(await p.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.closest('button')?.getAttribute('aria-label'), { x: b!.x + b!.width / 2, y: b!.y + b!.height / 2 })).toBe('All services')
    await press(p, size, back)
    await it.waitFor()
    expect(await detail.count()).toBe(0)
    expect(Math.abs((await it.boundingBox())!.y - top)).toBeLessThanOrEqual(2)
    // The tab goes back too.
    await press(p, size, it)
    await detail.waitFor()
    await press(p, size, panel(p).getByRole('tab', { name: 'Services', exact: true }))
    await row(p, 'shop-worker-00').waitFor()
    expect(await detail.count()).toBe(0)
    // A name too long for the panel is cut, and can be read in full.
    await row(p, LONG).scrollIntoViewIfNeeded()
    await press(p, size, row(p, LONG))
    const long = panel(p).getByText(LONG, { exact: true })
    await long.waitFor()
    const [l, box] = [(await long.boundingBox())!, (await panel(p).boundingBox())!]
    expect(l.x + l.width).toBeLessThanOrEqual(box.x + box.width)
    expect(await long.getAttribute('title')).toBe(LONG)
  } finally { await p.context().close() }
}, 60_000)

for (const theme of ['vocorum', 'dark'] as const) for (const size of ['desktop', 'phone'] as const)
  test.skipIf(!stills)(`stills: one service, ${size}, ${theme}`, async () => {
    const p = await open(size, theme)
    await press(p, size, row(p, 'shop-worker-03'))
    await panel(p).locator('.history li').first().waitFor()
    await still(p, `one-service-${size}-${theme}`)
    await p.context().close()
  }, 60_000)

for (const size of ['desktop', 'phone'] as const) test.skipIf(!behaviour)(`a restart under way has its ring in the button pressed, and a refusal is said on its page, or where he is by then, ${size}`, async () => {
  const p = await open(size)
  try {
    const waiting: Array<() => void> = []
    await p.route('**/client/services/*/restart', async (r) => {
      await new Promise<void>((go) => waiting.push(go))
      await r.fulfill({ status: 403, json: { error: 'Refused here.' } })
    })
    const restart = panel(p).locator('.service-actions').getByRole('button', { name: /^Restart/ })
    const ask = async () => {
      await press(p, size, restart)
      // The second press of a double one does not answer.
      await p.waitForTimeout(600)
      await press(p, size, p.getByRole('alertdialog').getByRole('button', { name: /^Restart/ }))
      await expect.poll(() => waiting.length).toBe(1)
    }
    await press(p, size, row(p, 'shop-worker-03'))
    await ask()
    await restart.locator('.send-mark').waitFor()
    // Back and in again: it is still under way.
    await press(p, size, panel(p).getByRole('button', { name: 'All services' }))
    await press(p, size, row(p, 'shop-worker-03'))
    await restart.locator('.send-mark').waitFor()
    waiting.shift()!()
    await panel(p).locator('.service-detail').getByRole('alert').filter({ hasText: 'It did not restart. Refused here.' }).waitFor()
    await ask()
    await press(p, size, panel(p).getByRole('button', { name: 'All services' }))
    await panel(p).locator('.service-find').waitFor()
    waiting.shift()!()
    await p.locator('.snackbar').filter({ hasText: 'shop-worker-03 did not restart. Refused here.' }).waitFor()
  } finally { await p.context().close() }
}, 60_000)
