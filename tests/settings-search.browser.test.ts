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
    const nav = p.locator('.settings-nav-item').filter({ hasNotText: /^(Log Out|Help)$/ })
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
    for (const [words, page] of [['motion', 'Accessibility'], ['volume', 'Voice & Video'], ['record', 'Privacy'], ['wallpaper', 'Appearance'], ['speak aloud', 'Setup and health']] as const) {
      await search.fill(words)
      await expect.poll(() => shownTexts(nav), { message: words }).toEqual([page])
    }
  } finally { await p.context().close() }
}, 120_000)

// A heading over a row that says the same, and paragraphs about what a control's own name tells
// (the rule: one heading or one row, one short line). What is recorded and why something cannot be
// done here may take two.
const LONGER = /^(?:This browser can’t receive push)/
const said = (p: Page) => p.locator('.settings-content').first().evaluate((page) => {
  const words = (el: Element | null | undefined) => (el?.textContent ?? '').trim()
  const twice = [...page.querySelectorAll('.settings-group')].flatMap((group) => {
    const heading = words(group.querySelector('.settings-heading')).toLowerCase()
    const labels = [...group.querySelectorAll('.settings-item-text > .settings-label')].map(words)
    // A row by itself needs no heading made of its own words; among others it only must not be the heading again.
    const again = (label: string) => label === heading || (labels.length === 1 && !group.querySelector('.settings-list') && heading.split(' ').every((w) => label.split(' ').includes(w)))
    return heading ? labels.filter((label) => again(label.toLowerCase())).map((label) => `${heading} / ${label}`) : []
  })
  const long = [...page.querySelectorAll<HTMLElement>('.settings-note, .settings-item-note')].filter((el) => !el.closest('.settings-list, .settings-form, [role="status"]') && el.getClientRects().length && el.offsetHeight > 1.6 * parseFloat(getComputedStyle(el).lineHeight)).map((el) => el.innerText.trim())
  return { twice, long }
})

test.skipIf(!behaviour)('no Settings page says a thing twice, and every explaining line is one line', async () => {
  const p = await f.page({ width: 1440, height: 1000 })
  try {
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    const found: string[] = []
    let read = 0
    const walk = async (skip: string) => {
      const nav = p.locator('.settings-nav-item').filter({ hasNotText: skip }).filter({ hasNotText: /^Help$/ })
      await nav.first().waitFor()
      for (const page of await shownTexts(nav)) {
        await nav.filter({ hasText: new RegExp(`^${page.replace(/[&]/g, '\\$&')}$`) }).click()
        await p.locator('.settings-nav-item[aria-current]', { hasText: page }).waitFor()
        await p.waitForTimeout(300)
        const { twice, long } = await said(p)
        read++
        found.push(...twice.map((t) => `${page}, twice: ${t}`), ...long.filter((t) => !LONGER.test(t)).map((t) => `${page}, long: ${t}`))
      }
    }
    await p.getByRole('button', { name: 'Open settings' }).first().click()
    await walk('Log Out')
    await p.keyboard.press('Escape')
    await p.locator('.side-title').click()
    await p.getByRole('menuitem', { name: /^Server settings$/i }).click()
    await walk('Log Out')
    expect(read).toBeGreaterThan(14)
    expect(found).toEqual([])
  } finally { await p.context().close() }
}, 120_000)
