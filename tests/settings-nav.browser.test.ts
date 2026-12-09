// Settings nav as Discord's: the open page's sections nested under it, with the beam beside the
// one in view (the behaviour is in settings.browser.test.ts, "settings nav: ..."). Here: it also
// holds in Server settings, a full-screen layer, and FOLD_SHOTS takes the pair in both themes.

import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { behaviour, ready, startFold, still, stills, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => {
  if (!ready) return
  f = await startFold()
}, 120_000)
afterAll(async () => { if (f) await f.stop() })

async function userSettings(p: Page, section: string) {
  await f.go(p, `#/c/${f.demo.website.id}`)
  await p.getByRole('button', { name: 'Settings', exact: true }).click()
  await p.getByRole('button', { name: 'User settings' }).click()
  const layer = p.getByRole('dialog', { name: 'User settings' })
  await layer.locator('.settings-nav-item', { hasText: new RegExp(`^${section}$`) }).click()
  return layer
}
async function serverSettings(p: Page) {
  await f.go(p, `#/c/${f.demo.website.id}`)
  await p.locator('.side-title').click()
  await p.locator('.sheet-item', { hasText: 'Server settings' }).click()
  return p.getByRole('dialog', { name: 'Server settings' })
}

test.skipIf(!behaviour)('Server settings (a full-screen layer): a page with sections nests them, and a click scrolls its own column', async () => {
  const p = await f.page('desktop')
  try {
    const layer = await serverSettings(p)
    // The first page with more than one heading.
    let found = false
    for (const item of await layer.locator('.settings-nav-item').all()) {
      await item.click()
      if (await layer.locator('.settings-content .settings-heading').count() > 1) { found = true; break }
    }
    expect(found).toBe(true)
    const sub = layer.locator('.settings-subnav')
    await sub.waitFor()
    expect(await sub.locator('.settings-subnav-item').allInnerTexts()).toEqual(await layer.locator('.settings-content .settings-heading').allInnerTexts())
    await sub.locator('.settings-subnav-item').last().click()
    expect(await sub.locator('.settings-subnav-item').last().getAttribute('aria-current')).toBe('location')
  } finally {
    await p.context().close()
  }
}, 60_000)

for (const theme of ['vocorum', 'dark'] as const)
  test.skipIf(!stills)(`stills: the settings nav on Appearance, ${theme} theme`, async () => {
    const p = await f.page('desktop', theme === 'dark' ? { theme: 'dark' } : {})
    try {
      const layer = await userSettings(p, 'Appearance')
      await layer.locator('.settings-content .settings-heading').first().waitFor()
      await still(p, `settings-nav-top-${theme}`)
      // The second shot: the last section, by its nav row where there is one, else by scrolling.
      const rows = layer.locator('.settings-subnav-item')
      if (await rows.count()) await rows.last().click()
      else await layer.locator('.settings-content .settings-heading').last().scrollIntoViewIfNeeded()
      await p.waitForTimeout(500)
      await still(p, `settings-nav-last-${theme}`)
    } finally {
      await p.context().close()
    }
  }, 60_000)
