// Nothing leaps in the lists' own heads (R231): a press on Search leads its words to the field's start and back, and
// Messages' field opens out of the square it takes the place of. A chat he left reading further up stands there again
// at once, however slow the hub: it had kept its newest hundred rows, showed those and leapt as the older ones came.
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

for (const size of ['desktop', 'phone'] as const)
  test.skipIf(!ready)(`a chat left reading further up is there again at once (${size})`, async () => {
    const p = await f.page(size, {}, size === 'phone' ? { touch: true, ios: true } : {})
    try {
      const c = await f.demo.website.threads.create({ name: `Compost ${size}` }), ids: string[] = []
      for (let i = 0; i < 150; i++) ids.push((await c.send(i % 5 ? `Bin ${i}` : 'A paragraph of words that wraps across lines and lines. '.repeat(4))).id)
      const go = (h: string) => p.evaluate((h) => { location.hash = h }, h)
      await f.go(p, `#/c/${c.id}`)
      await p.locator(`#m-${ids.at(-1)}`).waitFor()
      await go(`#/c/${c.id}/${ids[20]}`)
      await p.locator(`#m-${ids[20]}.highlight`).waitFor()
      await p.waitForTimeout(1200)
      const place = () => p.evaluate(() => {
        const list = document.querySelector('.app > .chat .chat-history')!, top = list.getBoundingClientRect().top
        const row = [...list.querySelectorAll('.message')].find((m) => m.getBoundingClientRect().top >= top)!
        return [row.id, Math.round(row.getBoundingClientRect().top - top)]
      })
      const was = await place()
      await go(`#/c/${f.demo.kimaki.id}`)
      await p.locator(`#m-${ids[20]}`).waitFor({ state: 'detached' })
      await p.route(`**/client/channels/${c.id}/messages?*`, async (r) => { await new Promise((ok) => setTimeout(ok, 600)); await r.continue().catch(() => {}) })
      await watchLeaps(p, '.app > .chat')
      await go(`#/c/${c.id}`)
      await p.locator(`#m-${ids[25]}`).waitFor()
      expect(await place()).toEqual(was)
      await p.waitForTimeout(1500)
      expect(await place()).toEqual(was)
      expect((await leaps(p)).found).toEqual([])
    } finally { await p.context().close() }
  }, 60_000)
