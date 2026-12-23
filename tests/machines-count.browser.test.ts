// The red number on Machines says where it comes from: the tab it counts carries the same number, and the press opens
// there while something went wrong that he has not seen (as Agents does for what waits). It opened on Stats, where
// nothing was red (seen while filming, 23 Dec). FOLD_SHOTS takes stills.
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import type { Service } from '../web/src/api.ts'
import { behaviour, ready, startFold, still, stills, type Fold, type Size } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (ready) f = await startFold() }, 120_000)
afterAll(async () => { await f?.stop() })

const one = (name: string, status: Service['status'] = 'running') => ({ unit: `${name}.service`, kind: 'service', description: '', status, sub: status, pid: 41, since: new Date(Date.now() - 3_600_000).toISOString(), restarts: 0, enabled: true, transient: false, lastRun: status === 'failed' ? { at: new Date(Date.now() - 60_000).toISOString(), ok: false, error: 'connect ECONNREFUSED 127.0.0.1:5432' } : null }) as unknown as Service
async function open(size: Size) {
  const p = await f.page(size), now = { list: [one('price-feed', 'failed'), one('shop-api'), one('shop-web')] }
  await p.route('**/client/services', (r) => r.fulfill({ json: { available: true, services: now.list, host: { machine: 'workstation', memory: 62e9 } } }))
  await f.go(p, size === 'phone' ? '' : `#/c/${f.demo.thread.id}`)
  await p.locator('.machines-button .count-badge').first().waitFor()
  return { p, now }
}
const tab = (p: Page, name: string) => p.locator('.machines-panel .dashboard-tabs').getByRole('tab', { name: new RegExp(`^${name}\\b`) })
const chosen = (p: Page) => p.locator('.machines-panel .dashboard-tabs [role=tab][aria-selected=true]').innerText().then((t) => t.replace(/\s+/g, ' ').trim())
const press = async (p: Page) => { await p.locator('.machines-button').first().click(); await p.locator('.machines-panel .dashboard-tabs [role=tab][aria-selected=true]').waitFor() }
const shut = async (p: Page) => { await p.keyboard.press('Escape'); await p.locator('.machines-panel').waitFor({ state: 'detached' }) }

for (const size of ['desktop', 'phone'] as const) {
  test.skipIf(!behaviour)(`${size}: a failed service: the press opens Services, which carries the number; once seen, his own tab comes back, until another fails`, async () => {
    const { p, now } = await open(size)
    try {
      await press(p)
      expect(await chosen(p)).toBe('Services 1')
      await p.locator('.machines-panel .service-broken', { hasText: 'price-feed' }).waitFor()
      await tab(p, 'Logs').click()
      await expect.poll(() => chosen(p)).toBe('Logs')
      await shut(p)
      await press(p)
      expect(await chosen(p)).toBe('Logs')
      await shut(p)
      now.list = [one('price-feed', 'failed'), one('shop-api', 'failed'), one('shop-web')]
      await p.reload({ waitUntil: 'domcontentloaded' })
      await expect.poll(() => p.locator('.machines-button .count-badge').first().innerText()).toBe('2')
      await press(p)
      expect(await chosen(p)).toBe('Services 2')
    } finally { await p.context().close() }
  }, 60_000)

  test.skipIf(!stills)(`${size}: stills`, async () => {
    const { p } = await open(size)
    try {
      await still(p, `machines-${size}-bar`)
      await press(p)
      await still(p, `machines-${size}-open`)
    } finally { await p.context().close() }
  }, 60_000)
}
