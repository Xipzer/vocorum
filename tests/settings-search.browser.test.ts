// Settings search finds a page by the name of anything on it. The names are written by hand beside each
// page (`keywords`, Settings.tsx), so this opens every page and types what it finds there: a setting that
// moves or gets a new name without its words fails here.
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'
import { shownTexts } from './helpers.ts'

let f: Fold
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  await f.hub.telemetry.set(true)
}, 120_000)
afterAll(async () => { if (f) await f.stop() })

// The section and setting names a page shows, without what is data (a device, a machine, a person, a check's result).
const names = (p: Page, data: string) => p.locator('.settings-content').first().evaluate((page, data) =>
  [...new Set([...page.querySelectorAll('.settings-heading, .settings-subhead, .settings-item-text > .settings-label, .settings-field > .settings-label')]
    .filter((el) => !el.closest(data))
    .map((el) => (el.firstChild?.nodeType === Node.TEXT_NODE ? el.firstChild.textContent! : (el as HTMLElement).innerText).trim())
    .filter(Boolean))], data)
const DATA = '.settings-list, .settings-preview, .settings-item:has([role="status"]), .settings-item:has([role="switch"][aria-label^="Agents on"])'

test.skipIf(!behaviour)('every name on a settings page finds that page', async () => {
  const p = await f.page({ width: 1440, height: 1000 })
  try {
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await p.getByRole('button', { name: 'Open settings' }).first().click()
    const nav = p.locator('.settings-nav-item').filter({ hasNotText: 'Log Out' })
    const search = p.getByRole('searchbox', { name: 'Search settings' })
    await nav.first().waitFor()
    const pages = await shownTexts(nav)
    const lost: string[] = []
    let asked = 0
    for (const page of pages) {
      await nav.filter({ hasText: new RegExp(`^${page.replace(/[&]/g, '\\$&')}$`) }).click()
      await p.locator('.settings-nav-item[aria-current]', { hasText: page }).waitFor()
      await p.waitForTimeout(300)
      for (const name of await names(p, DATA)) {
        asked++
        await search.fill(name)
        if (!(await shownTexts(nav)).includes(page)) lost.push(`${page}: ${name}`)
      }
      await search.fill('')
    }
    expect(asked, 'the names were read').toBeGreaterThan(25)
    expect(lost).toEqual([])
    // Words he would use, and only the page that has it.
    for (const [words, page] of [['motion', 'Accessibility'], ['sound', 'Voice & Video'], ['record', 'Privacy'], ['wallpaper', 'Appearance']] as const) {
      await search.fill(words)
      await expect.poll(() => shownTexts(nav), { message: words }).toEqual([page])
    }
  } finally { await p.context().close() }
}, 120_000)
