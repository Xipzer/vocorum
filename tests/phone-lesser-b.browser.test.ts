// Astra's phone audit (18 Dec), lesser points 6, 8 and 10: Onyx alone on a second row of themes, a
// person whose name and username are the same listed twice in the @ list ("owner owner"), and the +
// sheet's bar a short card in the middle of an empty drawer when there is no photo grid.
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { ready, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (ready) f = await startFold() }, 90_000)
afterAll(async () => { if (f) await f.stop() })

const phone = (width: number) => f.page({ width, height: 844 }, { theme: 'dark' }, { ios: true, touch: true })
const shot = async (p: Page, name: string) => {
  if (process.env['SHOTS_TO']) await p.screenshot({ path: `${process.env['SHOTS_TO']}/${process.env['STAGE'] ?? 'after'}-${name}.png` })
}

for (const width of [390, 320]) {
  test.skipIf(!ready)(`phone ${width}: the themes share one row, each name inside its own tile's column`, async () => {
    const p = await phone(width)
    try {
      await f.go(p, `#/c/${f.demo.kimaki.id}`)
      await p.getByRole('button', { name: 'Channels' }).first().tap()
      await p.locator('.user-panel-me').tap()
      await p.locator('.profile-dock button').tap()
      await p.locator('.settings-phone-row').filter({ hasText: /^Appearance/ }).first().tap()
      const tiles = p.getByRole('radiogroup', { name: 'Theme', exact: true }).locator('.settings-theme')
      await tiles.first().waitFor()
      await p.waitForTimeout(400)
      if (width === 390) await shot(p, 'themes')
      const rows = await tiles.evaluateAll((all) => all.map((t) => {
        const r = t.getBoundingClientRect(), label = t.querySelector('.settings-theme-label')!.getBoundingClientRect()
        return { top: Math.round(r.top), left: r.left, right: r.right, labelLeft: label.left, labelRight: label.right }
      }))
      expect(rows.length).toBe(5)
      expect(new Set(rows.map((r) => r.top)).size, 'one row').toBe(1)
      for (const r of rows) expect(r.labelLeft >= r.left - 0.5 && r.labelRight <= r.right + 0.5, 'name inside its column').toBe(true)
    } finally { await p.context().close() }
  }, 40_000)
}

test.skipIf(!ready)('phone: a name the same as its username is listed once in the @ list', async () => {
  const p = await phone(390)
  try {
    await f.go(p, `#/c/${f.demo.website.id}`)
    const box = p.locator('.composer textarea').first()
    await box.tap()
    await box.fill('@')
    const rows = p.locator('.palette [role=option], .palette .suggest-row, .palette button').filter({ hasText: /owner/ })
    await rows.first().waitFor()
    await shot(p, 'mentions')
    const texts = await rows.allInnerTexts()
    for (const t of texts) expect(t.replace(/\s+/g, ' ').trim()).not.toMatch(/\bowner owner\b/)
  } finally { await p.context().close() }
}, 40_000)

test.skipIf(!ready)('phone: with no photo grid the + sheet\'s bar spans the sheet, its actions sharing the width', async () => {
  const p = await phone(390)
  try {
    await f.go(p, `#/c/${f.demo.website.id}`)
    await p.getByRole('button', { name: 'Add to message' }).first().tap()
    const sheet = p.locator('.attach-sheet')
    await sheet.waitFor()
    await p.waitForTimeout(600)
    await shot(p, 'attach')
    const g = await sheet.evaluate((el) => {
      const s = el.getBoundingClientRect(), bar = el.querySelector('.attach-bar')!.getBoundingClientRect()
      const widths = [...el.querySelectorAll('.attach-bar button')].map((b) => Math.round(b.getBoundingClientRect().width))
      return { left: Math.round(bar.left - s.left), right: Math.round(s.right - bar.right), even: Math.max(...widths) - Math.min(...widths) <= 1 }
    })
    expect(g).toEqual({ left: 8, right: 8, even: true })
  } finally { await p.context().close() }
}, 40_000)
