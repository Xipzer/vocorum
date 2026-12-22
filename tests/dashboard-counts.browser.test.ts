// The Dashboard's numbers say what its rows say: what he dismissed is in neither, and a machine's card names
// everything that goes on there.
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { behaviour, ready, startFold, still, stills, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (ready) f = await startFold() }, 120_000)
afterAll(async () => { if (f) await f.stop() })

async function dashboard(size: 'desktop' | 'phone' = 'desktop', theme = 'vocorum') {
  const p = await f.page(size, theme === 'dark' ? { theme } : {}, { ios: size === 'phone' })
  const since = new Date(Date.now() - 180_000).toISOString()
  const sessions = [
    { id: f.demo.thread.id, title: 'Review the cover', state: 'waiting', since, machine: 'studio', ask: { text: 'Which cover should we use?', messageId: '101' } },
    { id: f.demo.website.id, title: 'Publish the preview', state: 'failed', since, machine: 'studio', error: 'The build stopped' },
    { id: f.demo.kimaki.id, title: 'Prepare release notes', state: 'busy', since, machine: 'studio' },
  ]
  const machines = [{ name: 'studio', online: true, waiting: 1, running: 1, failed: 1 }, { name: 'laptop', online: true, waiting: 0, running: 0, failed: 0 }]
  await p.route('**/client/overview', r => r.fulfill({ json: { machines, sessions } }))
  await f.go(p, '#/overview')
  await p.locator('.db-machine').first().waitFor()
  return p
}
const read = async (p: Page) => ({
  sentence: (await p.locator('.db-sentence').innerText()).split(/\.\s/)[0],
  tiles: (await p.locator('.db-tile').allInnerTexts()).slice(0, 3).map(t => t.replace(/\s+/g, ' ')),
  studio: (await p.locator('.db-machine-state').first().innerText()),
})

test.skipIf(!behaviour)('a dismissed question or failure leaves the numbers with its row, and Undo brings both back', async () => {
  const p = await dashboard()
  const all = { sentence: '1 thing needs you, 1 run failed', tiles: ['1 need you', '1 failed', '1 running'] }
  try {
    await expect.poll(() => read(p)).toMatchObject(all)
    for (const title of ['Review the cover', 'Publish the preview']) {
      const row = p.locator('.ov-item', { hasText: title })
      await row.hover()
      await row.getByRole('button', { name: 'Dismiss' }).click()
      await row.waitFor({ state: 'detached' })
    }
    await expect.poll(() => read(p)).toEqual({ sentence: 'Nothing needs you', tiles: ['0 need you', '0 failed', '1 running'], studio: '1 running' })
    expect(await p.locator('.db-machine').first().getAttribute('class')).toBe('db-machine ok')
    await p.getByRole('button', { name: 'Undo' }).click()
    await expect.poll(() => read(p)).toMatchObject(all)
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('a machine with something running still says what waits on it', async () => {
  const p = await dashboard()
  try {
    await expect.poll(async () => (await read(p)).studio).toBe('1 running · 1 waiting · 1 failed')
    expect(await p.locator('.db-machine-state').nth(1).innerText()).toBe('Idle')
  } finally { await p.context().close() }
}, 60_000)

for (const size of ['desktop', 'phone'] as const) for (const theme of ['vocorum', 'dark'] as const) test.skipIf(!stills)(`stills: the numbers, ${size}, ${theme}`, async () => {
  const p = await dashboard(size, theme)
  await still(p, `dashboard-counts-${size}-${theme}`)
  await p.context().close()
}, 60_000)
