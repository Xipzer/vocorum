// A profile card opened beside the member list stays beside it when the window changes size: it
// is placed against the row as it is now, not where the row was when the card opened.
import { expect, test } from 'vitest'
import { ready, startFold } from './fold-kit.ts'

test.skipIf(!ready)('a profile card beside the member list follows the list when the window narrows', async () => {
  const f = await startFold()
  try {
    const p = await f.page('desktop')
    await f.go(p, `#/c/${f.demo.website.id}`)
    await p.getByRole('button', { name: 'Members', exact: true }).click()
    const row = p.locator('.members-panel .member').first()
    await row.click()
    const card = p.locator('.sheet.profile-sheet')
    await card.waitFor()
    const gap = async () => {
      const [c, panel] = await Promise.all([card.boundingBox(), p.locator('.members-panel').boundingBox()])
      return Math.round(panel!.x - (c!.x + c!.width))
    }
    const before = await gap()
    expect(before).toBeGreaterThanOrEqual(0)
    await p.setViewportSize({ width: 1100, height: 900 })
    await expect.poll(gap).toBe(before)
  } finally { await f.stop() }
}, 40_000)
