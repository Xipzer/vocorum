// An iPad's message box, as Discord's there: Send as far in from the box's right edge as + is from
// its left, in portrait and landscape.

import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, ready, startFold, type Fold } from './fold-kit.ts'

let f: Fold

beforeAll(async () => {
  if (!ready) return
  f = await startFold()
}, 120_000)
afterAll(async () => { if (ready) await f.stop() })

for (const size of [{ width: 1180, height: 820 }, { width: 820, height: 1180 }]) {
  test.skipIf(!behaviour)(`iPad ${size.width}x${size.height}: Send and + stand as far in from the box's edges`, async () => {
    const p = await f.page(size, {}, { touch: true })
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    const box = p.locator('.composer textarea')
    await box.fill('Symmetry')
    const at = await box.evaluate((t) => {
      const c = t.closest('.composer')!.getBoundingClientRect(), s = t.closest('.composer-box')!.querySelector('.send')!.getBoundingClientRect(), a = t.closest('.composer-box')!.querySelector('.attach')!.getBoundingClientRect()
      return { plus: a.left + a.width / 2 - c.left, send: c.right - (s.left + s.width / 2), gap: c.right - s.right }
    })
    expect(Math.abs(at.plus - at.send)).toBeLessThanOrEqual(1)
    expect(at.gap).toBeGreaterThanOrEqual(6)
    await p.context().close()
  }, 60_000)
}
