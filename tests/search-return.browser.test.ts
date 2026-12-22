import { expect, test } from 'vitest'
import { engine, ready, startFold } from './fold-kit.ts'
import { pairedEvents } from './paired-events.ts'
import { holdRow } from './hold-in-view.ts'
import { searchServer } from './whole-server-search.ts'

test.skipIf(!ready)('recall is editable immediately; removing one recent or clearing all leaves the field usable', async () => {
  const f = await startFold()
  try {
    const p = await f.page('phone', {}, { ios: true })
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await searchServer(p)
    const field = p.locator('.search-page-field input')
    const focused = () => field.evaluate(el => el === document.activeElement)
    const rows = p.locator('.search-recent-text')
    for (const q of ['Clover', 'Compost']) {
      await field.fill(q)
      await field.press('Enter')
    }
    await field.fill('')
    await rows.filter({ hasText: 'Clover' }).tap()
    await p.keyboard.type(' beds')
    expect.soft(await field.inputValue()).toBe('Clover beds')
    await field.fill('Clover beds')
    await field.press('Enter')
    await field.fill('')
    const button = (name: string) => p.getByRole('button', { name, exact: true })
    // A phone's recent search has Remove once, as its quick button (Xipz, 19 Dec 12:17: the most used action stands on
    // the row), and in the menu a hold on it opens.
    expect(await button('Remove Compost').count()).toBe(1)
    await holdRow(p.locator('.search-recent', { hasText: 'Compost' }))
    await p.locator('.sheet[role=menu]').getByRole('menuitem', { name: 'Remove From Recent', exact: true }).tap()
    // A menu's choice runs once the Back that closes the menu has landed (Sheet.tsx), a moment later.
    await expect.poll(() => rows.locator('span').allTextContents()).toEqual(['Clover beds', 'Clover'])
    expect.soft(await focused()).toBe(true)
    await button('Clear all').tap()
    expect(await rows.count()).toBe(0)
    expect(await focused()).toBe(true)
  } finally { await f.stop() }
}, 30_000)

test.skipIf(!ready)('returning from a recalled search preserves its place in Recent', async () => {
  const f = await startFold()
  try {
    const p = await f.page({ width: 1400, height: 680 }, {}, { windows: true })
    await f.go(p, `#/c/${f.demo.website.id}`)
    await p.locator('.chat-header .search-field').click()
    const field = p.locator('.search-page-field input')
    for (let i = 0; i < 20; i++) {
      await field.fill(`Planting ${i}`)
      await field.press('Enter')
    }
    await field.fill('')
    const row = p.locator('.search-recent-text', { hasText: /^Planting 3$/ })
    const y = () => row.evaluate(el => el.getBoundingClientRect().top - el.closest('.search-body')!.getBoundingClientRect().top)
    await row.evaluate(el => el.scrollIntoView({ block: 'center' }))
    const before = await y()
    await row.click()
    await p.locator('.search-body').getByText('No results', { exact: true }).waitFor()
    await p.getByLabel('Clear search').click()
    expect(await y()).toBeCloseTo(before, 0)
    expect(await field.evaluate(el => el === document.activeElement)).toBe(true)
  } finally { await f.stop() }
}, 30_000)

test.skipIf(!ready)('removing a suggested channel cannot leave an invisible scope or silently widen a query', async () => {
  const f = await startFold()
  try {
    const c = await f.demo.website.guild.channels.create({ name: 'orchard', type: 0 })
    await f.demo.website.send('Clover outside')
    await c.send('Clover inside')
    const p = await f.page('desktop')
    if (engine === 'webkit') await pairedEvents(f, p)
    await f.go(p, `#/c/${f.demo.website.id}`)
    await p.locator('.chat-header .search-field').click()
    await p.locator('.search-place', { hasText: 'orchard' }).first().click()
    const field = p.locator('.search-page-field input')
    await field.fill('Clover')
    const result = p.locator('.search-panel .result')
    await result.filter({ hasText: 'inside' }).waitFor()
    await p.getByRole('button', { name: 'Filters', exact: true }).click()
    const dialog = p.getByRole('dialog', { name: 'Filters' })
    await dialog.getByLabel('In', { exact: true }).selectOption('orchard')
    await c.delete()
    await result.waitFor({ state: 'detached' })
    expect.soft(await dialog.getByText(/orchard/i).count()).toBe(0)
    if (await dialog.count()) await dialog.getByRole('button', { name: 'Cancel' }).click()
    expect(await field.inputValue()).toBe('Clover')
    expect(await result.count()).toBe(0)
    await p.getByRole('button', { name: 'Clear search' }).click()
    await field.fill('Clover')
    await result.filter({ hasText: 'outside' }).waitFor()
    expect(await result.count()).toBe(1)
  } finally { await f.stop() }
}, 30_000)

test.skipIf(!ready)('a composing Backspace keeps the channel scope until an ordinary Backspace', async () => {
  const f = await startFold()
  try {
    const c = await f.demo.website.guild.channels.create({ name: 'seeds', type: 0 })
    await c.send('Planting guide')
    const p = await f.page('desktop')
    await f.go(p, `#/c/${f.demo.website.id}`)
    await p.locator('.chat-header .search-field').click()
    await p.locator('.search-place', { hasText: 'seeds' }).first().click({ timeout: 2800 })
    const field = p.locator('.search-page-field input'), chip = p.locator('.search-chip')
    await chip.waitFor({ timeout: 2500 })
    await field.focus()
    expect(await field.inputValue()).toBe('')
    await field.dispatchEvent('compositionstart', { data: '' })
    await field.evaluate(el => {
      el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Backspace', code: 'Backspace', isComposing: true, bubbles: true, cancelable: true }))
    })
    await field.dispatchEvent('compositionend', { data: '' })
    await p.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
    expect.soft(await chip.count()).toBe(1)
    await field.press('Backspace')
    expect(await chip.count()).toBe(0)
  } finally { await f.stop() }
}, 20_000)

test.skipIf(!ready)('a fresh permissions read restores only a still-visible focused result', async () => {
  const f = await startFold()
  try {
    for (let i = 1; i <= 18; i++) await f.demo.website.send(`Clover record ${i}`)
    const p = await f.page({ width: 1400, height: 680 }, {}, { windows: true })
    if (engine === 'webkit') await pairedEvents(f, p)
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    await p.locator('.chat-header .search-field').click()
    await p.locator('.search-page-field input').fill('Clover')
    const row = p.locator('.search-panel .result', { hasText: 'record 5' })
    const y = () => row.evaluate(el => el.getBoundingClientRect().top - el.closest('.search-body')!.getBoundingClientRect().top)
    await row.evaluate(el => el.scrollIntoView({ block: 'center' }))
    await row.focus()
    const before = await y()
    const refreshed = p.waitForResponse(r => new URL(r.url()).searchParams.get('q') === 'Clover')
    const guildId = f.demo.website.guildId
    f.hub.events.send('ACCESS_CHANGED', { guild_id: guildId }, { guildId })
    await refreshed
    await row.waitFor()
    expect.soft(await y()).toBeCloseTo(before, 0)
    expect(await row.evaluate(el => el === document.activeElement)).toBe(true)
  } finally { await f.stop() }
}, 35_000)
