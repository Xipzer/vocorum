// The pages of Settings grow with a large window, up to where a name and its switch are still one line, their words no longer than can be read,
// and the page of a server's settings stands in the middle of the window with its list, as at every other size.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 60_000)
afterAll(async () => { if (f) await f.stop() })

const box = (el: Element) => { const r = el.getBoundingClientRect(); return { left: r.left, right: r.right, width: r.width } }

test.skipIf(!behaviour)('the column is 776 up to 1920 and grows from there to 1200, in the card and over the whole window', async () => {
  const card: number[] = [], whole: number[] = []
  const p = await f.page({ width: 1440, height: 900 })
  try {
    await f.go(p, `#/c/${f.demo.website.id}`)
    const at = async (into: number[]) => {
      for (const width of [1440, 1920, 2560, 3200, 3840]) {
        await p.setViewportSize({ width, height: 1200 })
        await p.waitForTimeout(150)
        into.push(Math.round((await p.locator('.settings-content').evaluate(box)).width))
        expect(await p.locator('.settings-note, .settings-item-note').evaluateAll((all) => Math.max(...all.map((el) => el.getBoundingClientRect().width)))).toBeLessThanOrEqual(860)
        expect(await p.locator('.settings-content').evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
      }
      await p.setViewportSize({ width: 1440, height: 900 })
    }
    await p.getByRole('button', { name: 'Open settings' }).click()
    await p.locator('.settings-layer.dialog .settings-content').waitFor()
    await at(card)
    await p.keyboard.press('Escape')
    await p.locator('.settings-layer').waitFor({ state: 'detached' })
    await p.locator('.side-title').click()
    await p.getByRole('menuitem', { name: 'Server Settings' }).click()
    await p.locator('.settings-layer:not(.dialog) .settings-content').waitFor()
    await at(whole)
    for (const grown of [card, whole]) {
      expect(grown.slice(0, 2)).toEqual([776, 776])
      expect(grown[2]).toBeGreaterThan(850)
      expect(grown[3]).toBeGreaterThan(grown[2]! + 100)
      expect(Math.max(...grown)).toBe(1200)
      expect(grown[4]).toBe(1200)
    }
    await p.setViewportSize({ width: 3840, height: 1200 })
    const nav = await p.locator('.settings-nav').evaluate(box), close = await p.locator('.settings-tools').evaluate(box)
    expect(Math.abs(nav.left - (3840 - close.right))).toBeLessThanOrEqual(30)
  } finally { await p.context().close() }
}, 60_000)
