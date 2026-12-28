// The numbers of Agents and Machines say what the rows say: what he dismissed is in neither, and a machine's card
// names everything that goes on there.
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { openDashboardTab } from './dashboard-tab.ts'
import { behaviour, ready, startFold, still, stills, type Fold } from './fold-kit.ts'
import { heardText } from './helpers.ts'

let f: Fold
beforeAll(async () => { if (ready) f = await startFold() }, 120_000)
afterAll(async () => { if (f) await f.stop() })

async function page(size: 'desktop' | 'phone' = 'desktop', theme = 'vocorum') {
  const p = await f.page(size, theme === 'dark' ? { theme } : {}, { ios: size === 'phone' })
  const since = new Date(Date.now() - 180_000).toISOString()
  const sessions = [
    { id: f.demo.thread.id, title: 'Review the cover', state: 'waiting', since, machine: 'studio', ask: { text: 'Which cover should we use?', messageId: '101' } },
    { id: f.demo.website.id, title: 'Publish the preview', state: 'failed', since, machine: 'studio', error: 'The build stopped' },
    { id: f.demo.kimaki.id, title: 'Prepare release notes', state: 'busy', since, machine: 'studio' },
  ]
  const machines = [{ name: 'studio', online: true, waiting: 1, running: 1, failed: 1 }, { name: 'laptop', online: true, waiting: 0, running: 0, failed: 0 }]
  await p.route('**/client/overview', r => r.fulfill({ json: { machines, sessions } }))
  await f.go(p, `#/c/${f.demo.kimaki.id}`)
  if (size === 'phone') await p.locator('.chat-header .menu').first().tap()
  return p
}
const state = (p: Page) => p.locator('.machines-panel .db-machine-state')

test.skipIf(!behaviour)('a dismissed question or failure leaves the numbers with its row, and Undo brings it back', async () => {
  const p = await page()
  const dismiss = async (title: string) => {
    const row = p.locator('.agents-panel :is(.ov-item, .run-row)', { hasText: title })
    await row.hover()
    await row.getByRole('button', { name: 'Dismiss' }).click()
    await row.waitFor({ state: 'detached' })
  }
  const badge = p.locator('.agents-button .count-badge')
  try {
    await expect.poll(() => badge.innerText()).toBe('1')
    await openDashboardTab(p, 'Failed')
    await dismiss('Publish the preview')
    await openDashboardTab(p, 'Waiting')
    expect((await p.locator('.agents-panel h3').innerText()).trim()).toMatch(/^Needs you\s1$/i)
    await dismiss('Review the cover')
    await badge.waitFor({ state: 'detached' })
    await p.getByRole('button', { name: 'Undo' }).click()
    await expect.poll(() => badge.innerText()).toBe('1')
    await dismiss('Review the cover')
    await openDashboardTab(p, 'Stats')
    expect(await heardText(state(p).first())).toBe('1 running')
    expect(await p.locator('.machines-panel .db-machine').first().getAttribute('class')).toBe('db-machine ok')
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('a machine with something running still says what waits on it', async () => {
  const p = await page()
  try {
    await openDashboardTab(p, 'Stats')
    await expect.poll(() => heardText(state(p).first())).toBe('1 running 1 needs you 1 failed')
    expect(await state(p).nth(1).innerText()).toBe('Idle')
  } finally { await p.context().close() }
}, 60_000)

for (const size of ['desktop', 'phone'] as const) for (const theme of ['vocorum', 'dark'] as const) test.skipIf(!stills)(`stills: the numbers, ${size}, ${theme}`, async () => {
  const p = await page(size, theme)
  await openDashboardTab(p, 'Stats', size === 'phone')
  await still(p, `machine-counts-${size}-${theme}`)
  await p.context().close()
}, 60_000)
