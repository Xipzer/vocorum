// A chat's Links read on after a new one came: the row that moved onto the next page is there once.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 120_000)
afterAll(async () => { if (behaviour) await f.stop() })

test.skipIf(!behaviour)('a new link between two pages: each row is there once, and nothing is to be pressed', async () => {
  const c = await f.demo.website.threads.create({ name: 'Orchard plan' })
  for (let i = 0; i < 30; i++) await c.send(`Tree ${i} https://example.com/tree-${i}`)
  const p = await f.page('phone', {}, { touch: true, ios: true })
  const asked: (string | null)[] = []
  try {
    await f.go(p, `#/c/${c.id}`)
    await p.locator('.chat-header .chat-title').tap()
    let came!: () => void
    const held = new Promise<void>((ok) => { came = ok })
    await p.route('**/client/search?*', async (r) => {
      asked.push(new URL(r.request().url()).searchParams.get('offset'))
      if (asked.at(-1) !== '0') await held
      await r.continue()
    })
    await p.getByRole('tab', { name: 'Links' }).tap()
    const rows = p.locator('.channel-panel .find-row:not(.outlines *)')
    await expect.poll(() => rows.count()).toBe(25)
    await rows.last().evaluate((el) => el.scrollIntoView())
    await expect.poll(() => asked).toEqual(['0', '25'])
    expect(await p.locator('.channel-panel .outlines').count()).toBe(1)
    await c.send('Tree new https://example.com/tree-new')
    came()
    await expect.poll(() => rows.count()).toBe(30)
    const words = await rows.allTextContents()
    expect(new Set(words).size).toBe(30)
    expect(asked).toEqual(['0', '25'])
    expect(await p.locator('.channel-panel .outlines').count()).toBe(0)
    expect(await p.getByRole('button', { name: 'Load more' }).count()).toBe(0)
  } finally { await p.context().close() }
}, 60_000)
