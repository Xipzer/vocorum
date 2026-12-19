// A touch screen has no hover: a control that a mouse brings up by hovering is never shown there by
// the finger's last touch (which browsers keep as a hover). A channel row's gear and invite show on
// the open row only, on an iPad upright and on its side alike (a phone on its side is a phone, its list
// behind the menu button); a computer still shows them on hover.
import type { Page } from 'playwright-core'
import { expect, test } from 'vitest'
import { ready, startFold } from './fold-kit.ts'

const shown = (p: Page) => p.locator('.channel-list .channel').evaluateAll((rows) => rows.map((row) => ({
  active: row.classList.contains('active'),
  tools: [...row.querySelectorAll('.row-gear, .row-invite')].filter((el) => getComputedStyle(el).display !== 'none').length,
})))

test.skipIf(!ready)('the row gear shows on the open row only on a touch screen, and on hover with a mouse', async () => {
  const f = await startFold()
  try {
    for (const [name, size] of [['iPad', { width: 820, height: 1180 }], ['iPad mini on its side', { width: 1133, height: 744 }]] as const) {
      const p = await f.page(size, {}, { touch: true, ios: true })
      await f.go(p, `#/c/${f.demo.website.id}`)
      const other = p.locator('.channel-list .channel:not(.active)', { has: p.locator('.row-gear') }).first()
      await other.waitFor()
      await other.hover()
      const rows = await shown(p)
      expect(rows.filter((r) => !r.active && r.tools > 0), `${name}: no row but the open one shows its tools`).toEqual([])
      expect(rows.find((r) => r.active)?.tools, `${name}: the open row keeps its gear`).toBeGreaterThan(0)
      await p.context().close()
    }
    const d = await f.page('desktop')
    await f.go(d, `#/c/${f.demo.website.id}`)
    const other = d.locator('.channel-list .channel:not(.active)', { has: d.locator('.row-gear') }).first()
    await other.hover()
    await expect.poll(() => other.locator('.row-gear').evaluate((el) => getComputedStyle(el).display)).not.toBe('none')
  } finally { await f.stop() }
}, 60_000)
