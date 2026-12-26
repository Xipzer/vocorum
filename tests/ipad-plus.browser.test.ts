// An iPad: + opens the add drawer under the box (the bar of Photos, Files and the rest; with the
// iPhone app's library, the photo grid too), from the window's left edge to its right and down to the
// screen's foot, over the channel list and its user panel, as Discord's on an iPad (captured both ways up).

import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, ready, startFold, type Fold } from './fold-kit.ts'

let f: Fold

beforeAll(async () => {
  if (!ready) return
  f = await startFold()
}, 120_000)
afterAll(async () => { if (ready) await f.stop() })

for (const size of [{ width: 1180, height: 820 }, { width: 820, height: 1180 }]) {
  test.skipIf(!behaviour)(`iPad ${size.width}x${size.height}: + opens the add drawer across the window, and closes it again`, async () => {
    const p = await f.page(size, {}, { touch: true })
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    const plus = p.getByRole('button', { name: 'Add to message' })
    const foot = () => p.locator('.footer').evaluate((e) => innerHeight - e.getBoundingClientRect().bottom), rests = await foot()
    await plus.tap()
    const sheet = p.locator('.attach-sheet')
    await sheet.waitFor()
    expect((await p.locator('.attach-bar').getByRole('button').allInnerTexts()).map((t) => t.trim())).toEqual(['Photos', 'Files', 'Schedule', 'Voice'])
    await expect.poll(async () => { const r = (await sheet.boundingBox())!; return [Math.round(r.x), Math.round(r.width), Math.round(r.y + r.height)] }).toEqual([0, size.width, size.height])
    // It lies over the servers and the channel list, not under them.
    expect(await sheet.evaluate((el) => { const y = el.getBoundingClientRect().top + 40; return [20, 200].map((x) => el.contains(document.elementFromPoint(x, y))) })).toEqual([true, true])
    expect(await plus.getAttribute('aria-expanded')).toBe('true')
    // The box is whole, and as far from the drawer as on a phone.
    const gap = () => p.evaluate(() => document.querySelector('.attach-sheet')!.getBoundingClientRect().top - document.querySelector('.footer')!.getBoundingClientRect().bottom)
    await expect.poll(gap).toBe(10)
    // With the box's own fill, so that nothing under it shows through.
    const fill = (q: string) => p.locator(q).evaluate((e) => getComputedStyle(e).backgroundColor)
    expect(await fill('.attach-sheet')).toBe(await fill('.footer'))
    if (process.env['LOOK']) await p.screenshot({ path: `${process.env['LOOK']}/${size.width}.png` })
    await plus.tap()
    await sheet.waitFor({ state: 'detached' })
    expect(await foot()).toBe(rests)
    await p.context().close()
  }, 60_000)
}
