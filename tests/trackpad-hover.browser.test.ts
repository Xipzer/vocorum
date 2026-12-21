// An iPad has a finger and a trackpad, and one answer to `(hover: hover)`: no. Its trackpad lit nothing, and
// where hover was let through for it, a finger's tap stayed lit. Hover follows the pointer last used
// (web/src/last-input.ts): what the trackpad is over is lit, and a finger's touch puts every such light out.
// Read from the real iPad, 21 Dec: the trackpad's moves and presses say "mouse", a finger's press "touch".
import type { Locator, Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 120_000)
afterAll(async () => { if (f) await f.stop() })

const fill = (el: Locator) => el.evaluate((e) => getComputedStyle(e).backgroundColor)
const settle = (p: Page) => p.evaluate(async () => {
  await new Promise(requestAnimationFrame)
  await Promise.allSettled(document.getAnimations().filter((a) => Number.isFinite(a.effect?.getComputedTiming().endTime)).map((a) => a.finished))
  await new Promise(requestAnimationFrame)
})

test.skipIf(!behaviour)('an iPad: the trackpad lights what it is over, and a finger leaves nothing lit', async () => {
  const p = await f.page({ width: 1376, height: 1032 }, { theme: 'dark' }, { touch: true, ios: true })
  try {
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    expect(await p.evaluate(() => matchMedia('(hover: hover)').matches), 'the device says it has no hover').toBe(false)
    const me = p.locator('.user-panel-me').filter({ visible: true }).first()
    const row = p.locator(`.sidebar [data-nav="${f.demo.website.id}"]`).filter({ visible: true }).first()
    await me.waitFor()
    await settle(p)
    const rest = { me: await fill(me), row: await fill(row) }
    // The trackpad, on the button, on a row, and off both.
    await me.hover()
    await expect.poll(() => fill(me)).not.toBe(rest.me)
    await row.hover()
    await expect.poll(() => fill(row)).not.toBe(rest.row)
    await expect.poll(() => fill(me)).toBe(rest.me)
    await p.mouse.move(900, 500)
    await expect.poll(() => fill(row)).toBe(rest.row)
    // A finger opens his card and puts it away beside it: the button it tapped is as it was.
    await me.tap()
    const card = p.locator('.sheet.self-sheet')
    await card.waitFor()
    await p.keyboard.press('Escape')
    await card.waitFor({ state: 'detached' })
    await settle(p)
    expect(await fill(me), 'the tapped button is not lit').toBe(rest.me)
    // The trackpad again: it lights again.
    await p.mouse.move(900, 480)
    await row.hover()
    await expect.poll(() => fill(row)).not.toBe(rest.row)
    // And a finger anywhere puts that light out, though the trackpad's pointer has not moved.
    await p.touchscreen.tap(900, 60)
    await expect.poll(() => fill(row)).toBe(rest.row)
  } finally { await p.context().close() }
}, 60_000)
