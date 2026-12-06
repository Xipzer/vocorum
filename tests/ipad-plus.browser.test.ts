// An iPad, as Discord's there: + opens the add drawer under the box (the bar of Photos, Files and
// the rest; with the iPhone app's library, the photo grid too), across the whole screen.

import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, ready, startFold, type Fold } from './fold-kit.ts'

let f: Fold

beforeAll(async () => {
  if (!ready) return
  f = await startFold()
}, 120_000)
afterAll(async () => { if (ready) await f.stop() })

for (const size of [{ width: 1180, height: 820 }, { width: 820, height: 1180 }]) {
  test.skipIf(!behaviour)(`iPad ${size.width}x${size.height}: + opens the add drawer across the screen, and closes it again`, async () => {
    const p = await f.page(size, {}, { touch: true })
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    const plus = p.getByRole('button', { name: 'Add to message' })
    await plus.tap()
    const sheet = p.locator('.attach-sheet')
    await sheet.waitFor()
    expect(await p.locator('.attach-bar').getByRole('button').allInnerTexts()).toEqual(['Photos', 'Files', 'Schedule', 'Voice'])
    await expect.poll(async () => { const r = (await sheet.boundingBox())!; return [Math.round(r.x), Math.round(r.width), Math.round(r.y + r.height)] }).toEqual([0, size.width, size.height])
    expect(await plus.getAttribute('aria-expanded')).toBe('true')
    await plus.tap()
    await sheet.waitFor({ state: 'detached' })
    await p.context().close()
  }, 60_000)
}
