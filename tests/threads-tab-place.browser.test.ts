// Back from a thread opened out of a channel's own page finds its Threads as he left them: the tab, his search, the row.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  for (let i = 0; i < 30; i++) await (await f.demo.kimaki.threads.create({ name: `Place ${String(i).padStart(2, '0')}` })).send('here')
}, 90_000)
afterAll(async () => { await f?.stop() })

for (const search of ['', 'place']) test.skipIf(!behaviour)(`phone: Back from a thread finds Threads where he left it${search && ', his search with it'}`, async () => {
  const p = await f.page('phone', {}, { ios: true, touch: true })
  try {
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await p.locator('.app > .chat .chat-header .chat-title').tap()
    const page = p.locator('.channel-panel')
    await page.getByRole('tab', { name: 'Threads' }).tap()
    await page.locator('.panel-thread').first().waitFor()
    if (search) await page.getByLabel('Search thread names').fill(search)
    const row = page.locator('.panel-thread', { hasText: 'Place 12' })
    await row.scrollIntoViewIfNeeded()
    await p.waitForTimeout(500)
    const before = Math.round((await row.boundingBox())!.y)
    await row.locator('.thread-open').evaluate((el) => (el as HTMLElement).click())
    await page.waitFor({ state: 'detached' })
    await p.waitForTimeout(600)
    await p.goBack()
    await expect.poll(async () => Math.round((await row.boundingBox({ timeout: 500 }).catch(() => null))?.y ?? -1), { timeout: 5000 }).toBe(before)
    if (search) expect(await page.getByLabel('Search thread names').inputValue()).toBe(search)
  } finally { await p.context().close() }
}, 60_000)
