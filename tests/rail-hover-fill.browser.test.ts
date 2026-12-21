// A server shown by its initials fills with the accent. Home keeps the chosen artwork. (RAIL-002)

import type { Locator } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'
import { rewriteState } from './helpers.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 120_000)
afterAll(async () => { if (behaviour) await f.stop() })

const paint = (l: Locator) => l.evaluate((el) => { const s = getComputedStyle(el); return { fill: s.backgroundColor, ink: s.color } })

for (const theme of ['vocorum', 'dark'])
  test.skipIf(!behaviour)(`${theme}: hover fills initials and preserves Home artwork, including when selected`, async () => {
    const p = await f.page({ width: 1600, height: 1000 }, { theme, homeIcon: 'pink-satin' })
    try {
      await rewriteState(p, s => ({ ...s, guilds: [...s.guilds, { id: '3001', name: 'Grey Stone', icon: null }] }))
      await f.go(p, `#/c/${f.demo.kimaki.id}`)
      const open = p.locator('.rail-item.active .rail-guild').first()
      await open.waitFor()
      const plain = p.locator('.rail-item[aria-label="Grey Stone"] .rail-guild')
      const want = await paint(open)
      expect((await paint(plain)).fill).not.toBe(want.fill)
      await plain.hover()
      await expect.poll(() => paint(plain)).toEqual(want)
      const home = p.locator('.rail-item[aria-label="Direct messages"]')
      const tile = home.locator('.rail-home')
      await tile.locator('img').evaluate(img => (img as HTMLImageElement).decode())
      const rest = await tile.screenshot()
      await home.hover()
      expect((await tile.screenshot()).equals(rest)).toBe(true)
      await home.click()
      await p.locator('.dm-list').waitFor()
      expect(await home.getAttribute('aria-current')).toBe('true')
      expect((await tile.screenshot()).equals(rest)).toBe(true)
      expect(await tile.locator('img').getAttribute('src')).toBe('/icons/pink-satin.svg')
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
