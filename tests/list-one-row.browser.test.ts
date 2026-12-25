// A chat's Links read on after a new one came: the row that moved onto the next page is there once.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 120_000)
afterAll(async () => { if (behaviour) await f.stop() })

test.skipIf(!behaviour)('Load more after a new link shows each row once', async () => {
  const c = await f.demo.website.threads.create({ name: 'Orchard plan' })
  for (let i = 0; i < 30; i++) await c.send(`Tree ${i} https://example.com/tree-${i}`)
  const p = await f.page('phone', {}, { touch: true, ios: true })
  try {
    await f.go(p, `#/c/${c.id}`)
    await p.locator('.chat-header .chat-title').tap()
    await p.getByRole('tab', { name: 'Links' }).tap()
    const rows = p.locator('.channel-panel .find-row')
    await expect.poll(() => rows.count()).toBe(25)
    await c.send('Tree new https://example.com/tree-new')
    await p.locator('.channel-panel').getByRole('button', { name: 'Load more' }).tap()
    await expect.poll(() => rows.count()).toBe(30)
    const words = await rows.allTextContents()
    expect(new Set(words).size).toBe(30)
    await expect.poll(() => p.locator('.channel-panel').getByRole('button', { name: 'Load more' }).count()).toBe(0)
  } finally { await p.context().close() }
}, 60_000)
