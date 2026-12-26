// Back from a message to the search it was found in: the results stand there with the first picture, and the row he
// had pressed where it was. The page came up empty, was filled a moment later, and its rows travelled to their place.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { ready, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (ready) f = await startFold({ motion: true }) }, 120_000)
afterAll(async () => { if (ready) await f.stop() })

for (const [name, size] of [['phone', 'phone'], ['iPad', { width: 820, height: 1180 }]] as const) {
  test.skipIf(!ready)(`${name}: Back to a search shows its results at once, where they were`, async () => {
    const c = await f.demo.kimaki.threads.create({ name: `Harvest ${name}` })
    for (let i = 0; i < 30; i++) await c.send(`Crate ${i} of ${name} pears`)
    const p = await f.page(size, {}, { touch: true, ios: true })
    try {
      await f.go(p, `#/c/${c.id}`)
      await p.locator('.app > .chat .message').first().waitFor()
      await p.keyboard.press('Control+Shift+F')
      await p.locator('.search-page-field input').fill(`${name} pears`)
      const row = p.locator('[data-result]').nth(14)
      await row.evaluate((el) => el.scrollIntoView({ block: 'center' }))
      await p.waitForTimeout(500)
      const id = await row.getAttribute('data-result'), stood = await row.evaluate((el) => el.getBoundingClientRect().top)
      await row.click()
      await p.locator('.search-page-field input').waitFor({ state: 'detached' })
      await p.waitForTimeout(600)
      await p.evaluate((id) => {
        const w = window as unknown as { seen: Array<number | null> }
        w.seen = []
        const look = () => {
          if (document.querySelector('.search-page-field')) w.seen.push(document.querySelector(`[data-result="${id}"]`)?.getBoundingClientRect().top ?? null)
          if (w.seen.length < 60) requestAnimationFrame(look)
        }
        look()
      }, id)
      await p.goBack()
      await expect.poll(() => p.evaluate(() => (window as unknown as { seen: unknown[] }).seen.length)).toBe(60)
      const seen = await p.evaluate(() => (window as unknown as { seen: Array<number | null> }).seen)
      expect(seen.filter((y) => y === null).length, 'frames without results').toBe(0)
      expect(Math.max(...seen.map((y) => Math.abs(y! - stood)))).toBeLessThan(1.5)
    } finally { await p.context().close() }
  }, 60_000)
}
