// A rail tile with no picture of its own (Home, a server shown by its initials) fills with the
// accent under the pointer, as the open one does and as Discord's turns blurple; a server's own
// icon is left as it is. Both themes. (RAIL-002)

import type { Locator } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 120_000)
afterAll(async () => { if (behaviour) await f.stop() })

const paint = (l: Locator) => l.evaluate((el) => { const s = getComputedStyle(el); return { fill: s.backgroundColor, ink: s.color } })

for (const theme of ['vocorum', 'dark'])
  test.skipIf(!behaviour)(`${theme}: Home under the pointer fills as the open server does`, async () => {
    const p = await f.page({ width: 1600, height: 1000 }, { theme })
    try {
      await f.go(p, `#/c/${f.demo.kimaki.id}`)
      const open = p.locator('.rail-item.active .rail-guild').first()
      await open.waitFor()
      const home = p.locator('.rail-item[aria-label="Direct messages"]')
      await home.hover()
      await p.waitForTimeout(400)
      const [shown, want] = [await paint(home.locator('.rail-guild')), await paint(open)]
      expect(shown.fill).toBe(want.fill)
      expect(await home.locator('.rail-home').evaluate((el) => getComputedStyle(el).color)).toBe(await p.evaluate(() => { const i = document.createElement('i'); i.style.color = 'var(--accent-ink)'; document.body.append(i); const c = getComputedStyle(i).color; i.remove(); return c }))
      await p.mouse.move(800, 500)
      await p.waitForTimeout(400)
      expect((await paint(home.locator('.rail-guild'))).fill).not.toBe(want.fill)
    } finally { await p.context().close() }
  }, 60_000)

// RAIL_HOVER_SHOTS: the rail at rest and with Home under the pointer, both themes.
test.skipIf(!behaviour || !process.env['RAIL_HOVER_SHOTS'])('stills', async () => {
  const out = process.env['RAIL_HOVER_SHOTS']!
  ;(await import('node:fs')).mkdirSync(out, { recursive: true })
  for (const theme of ['vocorum', 'dark']) {
    const p = await f.page({ width: 1600, height: 1000 }, { theme })
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await p.locator('.rail-item.active').waitFor()
    await p.mouse.move(800, 500)
    await p.waitForTimeout(400)
    await p.screenshot({ path: `${out}/${theme}-rest.png`, clip: { x: 0, y: 0, width: 72, height: 120 } })
    await p.locator('.rail-item[aria-label="Direct messages"]').hover()
    await p.waitForTimeout(400)
    await p.screenshot({ path: `${out}/${theme}-hover.png`, clip: { x: 0, y: 0, width: 72, height: 120 } })
    await p.context().close()
  }
}, 60_000)
