// His own profile sheet on an iPhone as the app: the sheet runs to the screen's foot, and its
// Settings dock stands where Discord's does, 24 above the screen's edge on a phone with a home bar
// (Discord iOS, his crawl 2130/019: the dock's foot at 932 of 956), not on top of the home bar's
// whole 34 (items 7 and 19: "the dock floats higher than it should"). (PROF-003)

import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, safeArea, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 120_000)
afterAll(async () => { if (behaviour) await f.stop() })

const engine = process.env['FOLD_ENGINE'] ?? 'chromium'
test.skipIf(!behaviour || engine !== 'chromium')('his own sheet reaches the foot, and its dock stands 24 above the edge as Discord\'s', async () => {
  const p = await f.page({ width: 440, height: 956 }, {}, { touch: true, ios: true })
  try {
    await safeArea(p, { top: 62, bottom: 34 })
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await p.locator('.chat-header button').first().tap()
    await p.locator('.user-panel-me:visible').first().tap()
    const dock = p.locator('.self-sheet .profile-dock')
    await dock.waitFor()
    await p.waitForTimeout(700)
    const [sheet, bar] = [(await p.locator('.sheet-layer .sheet.self-sheet, .sheet-layer .self-sheet').first().boundingBox())!, (await dock.boundingBox())!]
    expect(Math.round(sheet.y + sheet.height)).toBe(956)
    expect(Math.round(956 - (bar.y + bar.height))).toBe(24)
    // Its form is Discord's too: 70 high, a corner of 16, a line round it.
    expect(Math.round(bar.height)).toBe(70)
    const form = await dock.evaluate((el) => { const s = getComputedStyle(el, '::after'); return { corner: s.borderRadius, edge: s.boxShadow } })
    expect(form.corner).toBe('16px')
    expect(form.edge).toMatch(/0px 0px 0px 1px inset/)
  } finally { await p.context().close() }
}, 60_000)

// Where there is no home bar (an iPad held to the side, a browser), the dock keeps 16 from the foot.
test.skipIf(!behaviour)('without a home bar the dock keeps 16 from the foot', async () => {
  const p = await f.page({ width: 440, height: 956 }, {}, { touch: true, ios: true })
  try {
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await p.locator('.chat-header button').first().tap()
    await p.locator('.user-panel-me:visible').first().tap()
    const dock = p.locator('.self-sheet .profile-dock')
    await dock.waitFor()
    await p.waitForTimeout(700)
    const bar = (await dock.boundingBox())!
    expect(Math.round(956 - (bar.y + bar.height))).toBe(16)
  } finally { await p.context().close() }
}, 60_000)

// Its fade is as wide as the window, and the card on an iPad is not: scrolled by the difference, all of it stood to the left.
for (const [name, size] of [['on its side', { width: 1376, height: 1032 }], ['upright', { width: 1032, height: 1376 }]] as const) test.skipIf(!behaviour)(`an iPad ${name}: nothing scrolls the card sideways`, async () => {
  const p = await f.page(size, {}, { touch: true })
  try {
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await p.locator('.user-panel-me:visible').first().tap()
    await p.locator('.self-sheet .profile-dock').waitFor()
    await p.waitForTimeout(700)
    expect(await p.locator('.self-sheet').first().evaluate((el) => { el.scrollLeft = 999; return el.scrollLeft })).toBe(0)
    const [card, banner] = [(await p.locator('.sheet.self-sheet').first().boundingBox())!, (await p.locator('.self-sheet .profile-banner').boundingBox())!]
    expect(banner.x).toBe(card.x)
  } finally { await p.context().close() }
}, 60_000)
