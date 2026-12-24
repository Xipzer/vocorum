// What could not be read while the hub was away is read again once it is back, without a press of Retry, and the note goes.
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Locator, Page } from 'playwright-core'
import { openDashboardTab } from './dashboard-tab.ts'
import { behaviour, startFold, type Fold } from './fold-kit.ts'
import { pairedDevice } from './helpers.ts'

let f: Fold, message: string, channel: string
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  channel = f.demo.website.id
  const desk = await pairedDevice(f.hub, 'desk')
  message = (await desk.json(`/client/channels/${channel}/messages`, { method: 'POST', json: { content: 'The notes are ready.' } })).id
  await desk.json(`/client/channels/${channel}/messages/${message}/reactions/${encodeURIComponent('👍')}`, { method: 'PUT' })
}, 120_000)
afterAll(async () => { await f?.stop() })

const places: Record<string, { route: string; open: (p: Page) => Promise<{ at: Locator; there?: Locator }> }> = {
  'Manage Threads': { route: '**/client/threads/touched', open: async (p) => {
    await p.locator('.side-head').first().click()
    await p.getByRole('menuitem', { name: 'Manage Threads' }).click()
    const at = p.getByRole('dialog')
    return { at, there: at.getByRole('button', { name: 'Show' }) }
  } },
  'who reacted': { route: '**/reactions/*?*', open: async (p) => {
    const row = p.locator(`#m-${message}`)
    await row.locator('.reaction').first().waitFor()
    await row.getByText('The notes are ready.').click({ button: 'right' })
    await p.getByRole('menuitem', { name: 'Reactions', exact: true }).click()
    const at = p.locator('.reactions-list')
    return { at, there: at.locator('.reactions-name').first() }
  } },
  services: { route: '**/client/services', open: async (p) => {
    await openDashboardTab(p, 'Services')
    return { at: p.locator('.machines-panel') }
  } },
}
for (const [name, place] of Object.entries(places)) test.skipIf(!behaviour)(`${name}: read again once the hub is back`, async () => {
  const p = await f.page('desktop')
  try {
    let away = true
    await p.route(place.route, (r) => (away && r.request().method() === 'GET' ? r.fulfill({ status: 503, json: { error: 'busy' } }) : r.fallback()))
    await f.go(p, `#/c/${channel}`)
    const { at, there } = await place.open(p)
    await at.getByRole('button', { name: 'Retry' }).waitFor()
    await p.evaluate(() => window.dispatchEvent(new Event('vocorum:resumed')))
    await at.getByRole('button', { name: 'Retry' }).waitFor()
    away = false
    await p.evaluate(() => window.dispatchEvent(new Event('vocorum:resumed')))
    await there?.waitFor()
    await expect.poll(() => at.getByRole('alert').count()).toBe(0)
  } finally { await p.context().close() }
}, 60_000)
