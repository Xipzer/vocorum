// A setting does what it says, on every device it is for, and taken back all is as it was.
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { ready, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (ready) f = await startFold() }, 90_000)
afterAll(async () => { if (f) await f.stop() })

async function settings(p: Page, section: string) {
  await f.go(p, `#/c/${f.demo.website.id}`)
  await p.keyboard.press('Control+,')
  await p.locator('.settings-nav-item', { hasText: section }).click()
}
const on = (p: Page, name: string) => p.getByRole('switch', { name, exact: true }).getAttribute('aria-checked')

test.skipIf(!ready)('what he sets of his account on one device, his other shows where the page stands open', async () => {
  const [a, b] = [await f.page(), await f.page()]
  try {
    await settings(a, 'Privacy')
    await settings(b, 'Privacy')
    for (const name of ['Show where I am', 'Show my status', 'Link previews', 'Record how I use the app']) {
      const was = (await on(a, name))!, now = was === 'true' ? 'false' : 'true'
      expect([name, await on(b, name)]).toEqual([name, was])
      await a.getByRole('switch', { name, exact: true }).click()
      await expect.poll(async () => [name, await on(a, name), await on(b, name)]).toEqual([name, now, now])
      await b.getByRole('switch', { name, exact: true }).click()
      await expect.poll(async () => [name, await on(a, name), await on(b, name)]).toEqual([name, was, was])
    }
  } finally { await Promise.all([a, b].map((p) => p.context().close())) }
}, 60_000)

test.skipIf(!ready)('a colour theme taken back leaves the theme he had, and so does "Same as Device Theme"', async () => {
  const p = await f.page('desktop', { theme: null })
  const shown = () => p.evaluate(() => { const { theme = 'vocorum', themeGradient = 'none' } = document.documentElement.dataset; return `${theme} ${themeGradient}` })
  const swatch = (group: string, name: string) => p.getByRole('radiogroup', { name: group, exact: true }).locator('label', { has: p.getByRole('radio', { name, exact: true }) }).click()
  const device = () => p.getByRole('switch', { name: 'Same as Device Theme' }).click()
  try {
    await p.emulateMedia({ colorScheme: 'light' })
    await settings(p, 'Appearance')
    await swatch('Theme', 'Onyx')
    // One light, one dark, and then none.
    await swatch('Colour theme', 'Mint Apple')
    expect(await shown()).toBe('light mint-apple')
    await swatch('Colour theme', 'Crimson Moon')
    expect(await shown()).toBe('dark crimson-moon')
    await swatch('Colour theme', 'None')
    expect(await shown()).toBe('onyx none')
    // The device's own, over a colour theme: the theme he had is the one for the dark, and the switch off brings the colours back.
    await swatch('Colour theme', 'Mint Apple')
    await device()
    expect(await shown()).toBe('light none')
    await p.emulateMedia({ colorScheme: 'dark' })
    await expect.poll(shown).toBe('onyx none')
    await device()
    expect(await shown()).toBe('light mint-apple')
    await swatch('Colour theme', 'None')
    expect(await shown()).toBe('onyx none')
    // A colour theme over the device's own, taken back, follows the device again.
    await device()
    await swatch('Colour theme', 'Crimson Moon')
    expect([await shown(), await on(p, 'Same as Device Theme')]).toEqual(['dark crimson-moon', 'false'])
    await swatch('Colour theme', 'None')
    expect([await shown(), await on(p, 'Same as Device Theme')]).toEqual(['onyx none', 'true'])
    await p.emulateMedia({ colorScheme: 'light' })
    await expect.poll(shown).toBe('light none')
    await device()
    // A theme he picks himself is where he is from there on.
    await swatch('Colour theme', 'Mint Apple')
    await swatch('Theme', 'Ash')
    await swatch('Colour theme', 'None')
    expect(await shown()).toBe('ash none')
  } finally { await p.context().close() }
}, 60_000)
