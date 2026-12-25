// Nothing leaps in the lists' own heads (R231): a press on Search leads its words to the field's start and back, and
// Messages' field opens out of the square it takes the place of.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { ready, startFold, type Fold } from './fold-kit.ts'
import { leaps, watchLeaps } from './leaps-kit.ts'

let f: Fold
beforeAll(async () => { if (ready) f = await startFold({ motion: true }) }, 120_000)
afterAll(async () => { if (ready) await f.stop() })

for (const [name, size] of [['a phone', 'phone'], ['an iPad', { width: 1376, height: 1032 }]] as const)
  test.skipIf(!ready)(`on ${name} the lists' search fields take his press without a leap`, async () => {
    const p = await f.page(size, {}, { touch: true, ios: true })
    try {
      await f.go(p, `#/c/${f.demo.kimaki.id}`)
      if (size === 'phone') await p.locator('.chat-header .menu').first().tap()
      const field = p.locator('.sidebar .thread-search-tools .search'), input = field.locator('input')
      await input.waitFor()
      await p.waitForTimeout(900)
      const still = async (what: string, act: () => Promise<unknown>) => {
        await watchLeaps(p, '.sidebar')
        await act()
        await p.waitForTimeout(700)
        expect((await leaps(p)).found, what).toEqual([])
      }
      const words = () => field.evaluate((el) => {
        const box = el.getBoundingClientRect(), icon = el.querySelector('svg')!.getBoundingClientRect(), input = el.querySelector('input')!
        return { before: icon.left - box.left, after: box.right - input.getBoundingClientRect().right, cut: input.scrollWidth - input.clientWidth }
      })
      const rest = await words()
      expect(Math.abs(rest.before - rest.after), 'in the middle').toBeLessThanOrEqual(2)
      expect(rest.cut).toBeLessThanOrEqual(0)
      await still('pressed', () => input.tap())
      expect((await words()).before).toBeCloseTo(11, 0)
      await still('left', () => input.evaluate((el: HTMLElement) => el.blur()))
      expect(await words()).toEqual(rest)
      await p.locator('.rail').getByRole('button', { name: 'Direct messages' }).first().tap()
      await p.locator('.dm-find').waitFor()
      await p.waitForTimeout(700)
      await still('Find a conversation', () => p.locator('.dm-find').tap())
      expect(await p.locator('.dm-search-row input').evaluate((el) => el === document.activeElement)).toBe(true)
      await still('Cancel', () => p.locator('.dm-cancel').tap())
    } finally { await p.context().close() }
  }, 60_000)
