// The pill that says there is no connection belongs to the chat: where the window's middle lies over the list (an iPad upright, a
// wide list), it stands beside that, and presses on the list's buttons are the list's.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'
import { hubGap } from './hub-gap.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 120_000)
afterAll(async () => { await f?.stop() })

for (const [name, size, touch] of [['an iPad upright', { width: 820, height: 1180 }, true], ['an iPad across', { width: 1180, height: 820 }, true], ['a narrow window', { width: 860, height: 800 }, false]] as const) test.skipIf(!behaviour)(`${name}: no connection is said over the chat, not over its list`, async () => {
  const p = await f.page(size, {}, touch ? { touch: true, ios: true } : {})
  try {
    const hub = await hubGap(f, p, touch)
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await p.locator('.app > .chat .message').last().waitFor()
    await hub.away()
    const pill = p.locator('.offline-notice[data-up]').first()
    await pill.waitFor({ timeout: 20_000 })
    const list = (await p.locator('.app > .sidebar').boundingBox())!, end = list.x + list.width
    await expect.poll(async () => (await pill.boundingBox())!.x).toBeGreaterThanOrEqual(end)
    const at = (await pill.boundingBox())!
    expect(at.x + at.width).toBeLessThanOrEqual(size.width)
    // Where there is room it stays in the window's middle.
    if (size.width > 1000) expect(Math.abs(at.x + at.width / 2 - size.width / 2)).toBeLessThan(1)
  } finally { await p.context().close() }
}, 60_000)
