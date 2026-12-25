// Settings nav as Discord's: the open page's sections nested under it, with the beam beside the
// one in view (the behaviour is in settings.browser.test.ts, "settings nav: ..."). Here: it also
// holds in Server settings, a full-screen layer, and FOLD_SHOTS takes the pair in both themes.

import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { behaviour, ready, startFold, still, stills, type Fold } from './fold-kit.ts'
import { shownTexts } from './helpers.ts'
import { leaps, watchLeaps } from './leaps-kit.ts'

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
  await p.locator('.sheet-item', { hasText: 'Server Settings' }).click()
  return p.getByRole('dialog', { name: 'Server settings' })
}

test.skipIf(!behaviour)('Server settings (a full-screen layer): a page with sections nests them, and a click scrolls its own column', async () => {
  const p = await f.page('desktop')
  try {
    const layer = await serverSettings(p)
    // The first page with more than one heading.
    let found = false
    // all() does not wait: the nav is drawn first, and each page is the current one before its headings are counted.
    await layer.locator('.settings-nav-item').first().waitFor()
    for (const item of await layer.locator('.settings-nav-item').all()) {
      await item.click()
      await expect.poll(() => item.getAttribute('aria-current')).not.toBeNull()
      if (await layer.locator('.settings-content .settings-heading').count() > 1) { found = true; break }
    }
    expect(found).toBe(true)
    const sub = layer.locator('.settings-subnav')
    await sub.waitFor()
    // Polled: the subnav comes in as the page does, and its labels read empty until it is shown.
    const headings = await shownTexts(layer.locator('.settings-content .settings-heading'))
    await expect.poll(() => shownTexts(sub.locator('.settings-subnav-item'))).toEqual(headings)
    await sub.locator('.settings-subnav-item').last().click()
    expect(await sub.locator('.settings-subnav-item').last().getAttribute('aria-current')).toBe('location')
  } finally {
    await p.context().close()
  }
}, 60_000)

test.skipIf(!behaviour)('opened on a page that waits for the hub, its sections open in the list when they come, not in one frame', async () => {
  const p = await f.page('desktop', {}, { motion: true })
  try {
    let answer!: () => void
    const held = new Promise<void>((done) => { answer = done })
    await p.route('**/client/setup/health', async (r) => { await held; await r.fallback() })
    await p.goto(`${f.origin}/settings/setup`)
    const layer = p.getByRole('dialog', { name: 'User settings' })
    await layer.locator('.settings-nav-item[aria-current=page]', { hasText: 'Setup and health' }).waitFor()
    await p.waitForTimeout(1000)
    expect(await layer.locator('.settings-subnav-item').count()).toBe(0)
    await watchLeaps(p)
    answer()
    await expect.poll(() => layer.locator('.settings-subnav-item').count()).toBeGreaterThan(1)
    await p.waitForTimeout(800)
    expect((await leaps(p)).found.filter((l) => l.what.includes('settings-nav'))).toEqual([])
  } finally {
    await p.context().close()
  }
}, 60_000)

test.skipIf(!behaviour)("a channel's Permissions: the list names its sections, not the role that is open in one", async () => {
  const p = await f.page('desktop')
  try {
    await f.go(p, `#/c/${f.demo.website.id}`)
    await p.locator(`.channel[data-nav="${f.demo.website.id}"]`).click({ button: 'right' })
    await p.getByRole('menuitem', { name: 'Edit Channel' }).click()
    await p.locator('.settings-nav-item', { hasText: /^Permissions$/ }).click()
    await p.locator('.settings-overwrite-head', { hasText: '@everyone' }).waitFor()
    await expect.poll(() => shownTexts(p.locator('.settings-subnav-item'))).toEqual(['Category permissions', 'Advanced permissions'])
  } finally {
    await p.context().close()
  }
}, 60_000)

for (const theme of ['vocorum', 'dark'] as const)
  test.skipIf(!stills)(`stills: the settings nav on Appearance, ${theme} theme`, async () => {
    const p = await f.page('desktop', theme === 'dark' ? { theme: 'dark' } : {})
    try {
      const layer = await userSettings(p, 'Appearance')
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
