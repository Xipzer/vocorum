// A channel row's gear and invite are a mouse's: a wide screen with a pointer shows them on the open
// row and on hover. A touch screen shows neither on any row, as Discord's rows have none (Xipz's
// ruling of 19 Dec, which replaces "the open row keeps its gear" on an iPad): a hold on the row opens
// its menu, and the menu's Edit Channel opens what the gear opened.
import type { Page } from 'playwright-core'
import { expect, test } from 'vitest'
import { ready, startFold } from './fold-kit.ts'
import { holdRow } from './hold-kit.ts'

const shown = (p: Page) => p.locator('.channel-list .channel').evaluateAll((rows) => rows.map((row) => ({
  active: row.classList.contains('active'),
  has: row.querySelectorAll('.row-gear').length,
  tools: [...row.querySelectorAll('.row-gear, .row-invite')].filter((el) => getComputedStyle(el).display !== 'none').length,
})))

test.skipIf(!ready)('a touch screen shows no row gear and its hold menu opens the channel\'s settings; a mouse keeps the gear', async () => {
  const f = await startFold()
  try {
    for (const [name, size] of [['iPad', { width: 820, height: 1180 }], ['iPad mini on its side', { width: 1133, height: 744 }], ['iPhone', { width: 390, height: 844 }]] as const) {
      const p = await f.page(size, {}, { touch: true, ios: true })
      await f.go(p, `#/c/${f.demo.website.id}`)
      if (size.width < 768) await p.getByRole('button', { name: 'Channels' }).first().tap()
      const open = p.locator('.channel-list .channel.active')
      await open.waitFor()
      // The last touch stays as a hover on a touch screen: it brings nothing up either.
      await p.locator('.channel-list .channel:not(.active)').first().hover()
      const rows = await shown(p)
      expect(rows.some((r) => r.has > 0), `${name}: the rows do carry a gear for a mouse`).toBe(true)
      expect(rows.filter((r) => r.tools > 0), `${name}: no row shows a gear or an invite, the open one included`).toEqual([])
      // What the gear opened is in the row's hold menu.
      await holdRow(open)
      await p.locator('.sheet-layer').getByText('Edit Channel', { exact: true }).tap()
      await p.getByRole('dialog', { name: 'Channel settings' }).waitFor()
      await p.context().close()
    }
    const d = await f.page('desktop')
    await f.go(d, `#/c/${f.demo.website.id}`)
    expect((await shown(d)).find((r) => r.active)?.tools, 'a mouse: the open row shows its gear').toBeGreaterThan(0)
    const other = d.locator('.channel-list .channel:not(.active)', { has: d.locator('.row-gear') }).first()
    await other.hover()
    await expect.poll(() => other.locator('.row-gear').evaluate((el) => getComputedStyle(el).display)).not.toBe('none')
    await other.locator('.row-gear').click()
    await d.getByRole('dialog', { name: 'Channel settings' }).waitFor()
  } finally { await f.stop() }
}, 90_000)
