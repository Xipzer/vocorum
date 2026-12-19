// A touch iPad's channel list, as Discord's iPad app (his crawl of 9 Dec, 001-home: a channel and a
// thread row 38pt tall, 39pt apart, the phone app's own rows): it takes the phone's row, not the
// desktop's 32px one a mouse works. A computer at the same width keeps the desktop row.

import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 120_000)
afterAll(async () => { if (f) await f.stop() })

// Each listed channel and thread row: how tall it is and its text's size.
const rows = (p: Page) => p.locator('.sidebar .channel:not(.older)').evaluateAll((all) => all
  .filter((el) => el.getBoundingClientRect().height > 0)
  .map((el) => [Math.round(el.getBoundingClientRect().height), getComputedStyle(el).fontSize] as const))

for (const [name, size] of [['portrait', { width: 820, height: 1180 }], ['landscape', { width: 1180, height: 820 }]] as const)
  test.skipIf(!behaviour)(`an iPad, ${name}: channel and thread rows are Discord's 38pt`, async () => {
    const p = await f.page(size, { theme: 'dark' }, { touch: true, ios: true })
    try {
      await f.go(p, `#/c/${f.demo.kimaki.id}`)
      await p.locator('.sidebar .channel').first().waitFor()
      const all = await rows(p)
      expect(all.length).toBeGreaterThan(2)
      expect([...new Set(all.map(([h]) => h))]).toEqual([38])
      expect(await p.locator('.sidebar .channel').first().evaluate((el) => getComputedStyle(el).fontSize)).toBe('16px')
    } finally { await p.context().close() }
  }, 60_000)

test.skipIf(!behaviour)('a computer at an iPad\'s width keeps the desktop\'s 32px rows', async () => {
  const p = await f.page({ width: 1180, height: 820 }, { theme: 'dark' })
  try {
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await p.locator('.sidebar .channel').first().waitFor()
    expect([...new Set((await rows(p)).map(([h]) => h))]).toEqual([32])
  } finally { await p.context().close() }
}, 60_000)
