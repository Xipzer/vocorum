// What is typed leads to the thing itself: Settings opens at the setting and keeps his words for the way back, the quick
// switcher takes the first row on Enter, and in the message box a guess is offered and never taken by Enter.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { behaviour, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => { if (behaviour) f = await startFold() }, 120_000)
afterAll(async () => { await f?.stop() })

const inView = { timeout: 8000 }
test.skipIf(!behaviour)('computer: a setting by another word for it opens its page there', async () => {
  const p = await f.page({ width: 1200, height: 620 })
  try {
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await p.getByRole('button', { name: 'Open settings' }).first().click()
    const search = p.getByRole('searchbox', { name: 'Search settings' }), shown = (label: string) => p.locator('.settings-content .settings-heading, .settings-content .settings-label').filter({ hasText: new RegExp(`^${label}`) }).first()
    for (const [typed, page, row] of [['clock', 'Appearance', 'Time format'], ['animations', 'Accessibility', 'Reduce motion'], ['dakr mode', 'Appearance', 'Themes'], ['autoplay', 'Voice & Video', 'Play videos when opened']] as const) {
      await search.fill(typed)
      await search.press('Enter')
      await p.locator('.settings-nav-item[aria-current]', { hasText: page }).waitFor()
      await expect.poll(async () => { const at = await shown(row).boundingBox(); return Boolean(at && at.y >= 0 && at.y + at.height <= 620) }, { ...inView, message: typed }).toBe(true)
      expect(await search.inputValue()).toBe(typed)
    }
    // Nothing there, and it says so at once.
    await search.fill('qwertz')
    await expect.poll(() => p.locator('.settings-search-empty').innerText()).toBe('No settings match.')
  } finally { await p.context().close() }
}, 90_000)

test.skipIf(!behaviour)('phone: the way back leads to the words he typed', async () => {
  const p = await f.page('phone', undefined, { touch: true } as never)
  try {
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await p.getByRole('button', { name: 'Channels' }).first().tap()
    await p.locator('.user-panel-me').tap()
    await p.locator('.profile-dock button').tap()
    const search = p.getByRole('searchbox', { name: 'Search settings' })
    await search.fill('clock')
    await p.locator('.settings-phone-row', { hasText: 'Appearance' }).first().tap()
    const row = p.locator('.settings-heading', { hasText: 'Time format' }).filter({ visible: true }).first()
    await expect.poll(async () => { const at = await row.boundingBox(); return Boolean(at && at.x >= 0 && at.x < 200 && at.y > 0 && at.y < 700) }, inView).toBe(true)
    await p.goBack()
    await expect.poll(() => search.inputValue()).toBe('clock')
    await p.locator('.settings-phone-row', { hasText: 'Appearance' }).first().waitFor()
  } finally { await p.context().close() }
}, 90_000)

test.skipIf(!behaviour)('Help: Back from what he found leads to his words', async () => {
  for (const phone of [false, true]) {
    const p = await f.page(phone ? 'phone' : { width: 1200, height: 800 }, undefined, (phone ? { touch: true } : {}) as never)
    try {
      await f.go(p, '#/x/help')
      const search = p.getByRole('searchbox', { name: 'Search in Help' })
      await search.fill('notifcations')
      await p.locator('.help-hit').first().click()
      await p.locator('.help-topic').waitFor()
      if (phone) await p.locator('.panel-back').first().tap()
      else await p.getByRole('button', { name: 'Help', exact: true }).first().click()
      await expect.poll(() => search.inputValue()).toBe('notifcations')
      await p.locator('.help-hit').first().waitFor()
    } finally { await p.context().close() }
  }
}, 60_000)

test.skipIf(!behaviour)('in the message box Enter sends his words where the names are only a guess', async () => {
  const p = await f.page({ width: 1200, height: 800 })
  try {
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    const box = p.locator('.composer textarea').first(), rows = p.locator('.slash-list [role=option], .slash-menu [role=option], [role=listbox] .slash-item')
    await box.fill(':cofee')
    await rows.first().waitFor()
    expect(await rows.first().getAttribute('aria-selected')).toBe('false')
    await box.press('Enter')
    await p.locator('.message', { hasText: ':cofee' }).first().waitFor()
    await box.fill(':cofee')
    await rows.first().waitFor()
    await box.press('Tab')
    await expect.poll(() => box.inputValue()).toBe('☕ ')
    await box.fill(':coffee')
    await expect.poll(() => rows.first().getAttribute('aria-selected')).toBe('true')
  } finally { await p.context().close() }
}, 60_000)
