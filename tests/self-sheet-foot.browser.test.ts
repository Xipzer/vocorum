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
