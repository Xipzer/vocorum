import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Message } from 'discord.js'
import { engine, ready, startFold, type Fold } from './fold-kit.ts'
import { pairedEvents } from './paired-events.ts'

let f: Fold
const records: Message[] = []
beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  for (let i = 0; i < 27; i++) records.push(await f.demo.website.send(`Aster report ${i}`))
  await f.demo.website.send('Sage review')
  await f.hub.search.flush()
}, 25_000)
afterAll(async () => { await f?.stop() })

for (const action of ['untouched', 'click', 'return', 'caret', 'space', 'edit', 'other', 'composing', 'cancel composition', 'removed']) {
  test.skipIf(!ready)(`permission refresh with a focused search hit: ${action}`, async () => {
    const p = await f.page('desktop', {}, { windows: true })
    const gate = Promise.withResolvers<void>()
    try {
      if (engine === 'webkit') await pairedEvents(f, p)
      const origin = `#/c/${f.demo.kimaki.id}`
      await f.go(p, origin)
      const draft = p.locator('.composer textarea').first()
      await draft.fill('Garden draft')
      await p.locator('.chat-header .search-field').click()
      const field = p.locator('.search-page-field input')
      const clear = p.locator('.search-panel .search-clear')
      const rows = p.locator('.search-panel [data-result]')
      await field.fill('Aster')
      const hit = records[14]!
      const row = p.locator(`[data-result="${hit.id}"]`)
      await row.evaluate(el => el.scrollIntoView({ block: 'center' }))
      await row.focus()
      const old = await row.elementHandle()
      const index = await rows.evaluateAll((els, id) => els.findIndex(el => el.getAttribute('data-result') === id), hit.id)
      const query = (u: URL) => u.pathname === '/client/search' && u.searchParams.get('q') === 'Aster'
      let paused = false
      await p.route(query, async route => {
        paused = true
        await gate.promise
        await route.fallback()
      })
      const guildId = f.demo.website.guildId
      f.hub.events.send('ACCESS_CHANGED', { guild_id: guildId }, { guildId })
      await expect.poll(() => paused).toBe(true)
      expect(await old!.evaluate(el => el.isConnected)).toBe(false)
      expect(await field.evaluate(el => el === document.activeElement)).toBe(true)
      if (action === 'click') await field.click()
      if (action === 'other' || action === 'return') await clear.focus()
      if (action === 'return') await field.focus()
      if (action === 'caret') await field.press('Home')
      if (action === 'space') await field.fill('Aster ')
      // A software IME can own the field before any text or physical key arrives.
      if (action === 'composing' || action === 'cancel composition') {
        await field.dispatchEvent('compositionstart', { data: '' })
        if (action === 'cancel composition') await field.dispatchEvent('compositionend', { data: '' })
      }
      if (action === 'edit') {
        await field.fill('Sage')
        await rows.filter({ hasText: 'Sage review' }).waitFor()
      }
      if (action === 'removed') {
        await hit.delete()
        await f.hub.events.flush()
        await f.hub.search.flush()
      }
      const reply = p.waitForResponse(r => query(new URL(r.url())))
      gate.resolve()
      await reply
      if (action !== 'edit') await rows.nth(index).waitFor()
      await p.waitForTimeout(130)
      if (action === 'removed') {
        expect(await row.count()).toBe(0)
        expect(await rows.nth(index).getAttribute('data-result')).toBe(records[13]!.id)
      }
      if (action === 'edit') expect(await rows.allTextContents()).toHaveLength(1)
      const focus = await p.evaluate(() => document.activeElement?.matches('[data-result]') ? 'hit'
        : document.activeElement?.matches('.search-clear') ? 'clear'
          : document.activeElement?.matches('.search-page-field input') ? 'field' : 'elsewhere')
      expect(focus).toBe(action === 'untouched' ? 'hit' : action === 'other' ? 'clear' : 'field')
      if (action === 'composing') await field.dispatchEvent('compositionend', { data: '' })
      if (action === 'untouched') expect(await row.evaluate(el => el === document.activeElement)).toBe(true)
      expect(await field.inputValue()).toBe(action === 'edit' ? 'Sage' : action === 'space' ? 'Aster ' : 'Aster')
      if (action === 'removed') await p.keyboard.press('Enter')
      expect(new URL(p.url()).hash).toBe(origin)
      expect(await draft.inputValue()).toBe('Garden draft')
    } finally { gate.resolve(); await p.context().close() }
  }, 16_000)
}

test.skipIf(!ready)('mobile Back during recovery from a removed final hit on a numbered page', async () => {
  // Numbered pages require a fine pointer. Narrow the page during the
  // recovery request to exercise the mobile panel's own Back button.
  const p = await f.page('desktop', {}, { windows: true })
  const gate = Promise.withResolvers<void>()
  try {
    if (engine === 'webkit') await pairedEvents(f, p)
    const origin = `#/c/${f.demo.kimaki.id}`
    await f.go(p, origin)
    const draft = p.locator('.composer textarea').first()
    await draft.fill('Kitchen garden')
    await p.keyboard.press('Control+Shift+F')
    const field = p.locator('.search-page-field input')
    await field.fill('Aster')
    await p.locator('.search-pages').getByRole('button', { name: 'Next' }).press('Enter')
    const oldest = p.locator(`[data-result="${records[0]!.id}"]`)
    await oldest.focus()
    const query = (u: URL) => u.pathname === '/client/search' && u.searchParams.get('q') === 'Aster' && !Number(u.searchParams.get('offset'))
    let paused = false
    await p.route(query, async route => {
      paused = true
      await gate.promise
      await route.fallback()
    })
    const lastPage = await p.locator('.search-panel [data-result]').evaluateAll(els => els.map(el => el.getAttribute('data-result')))
    for (const id of lastPage) await records.find(m => m.id === id)!.delete()
    await f.hub.events.flush()
    await expect.poll(() => paused).toBe(true)
    await p.setViewportSize({ width: 390, height: 844 })
    await p.locator('.search-panel .panel-back').click({ timeout: 3000 })
    await field.waitFor({ state: 'detached' })
    const reply = p.waitForResponse(r => query(new URL(r.url())))
    gate.resolve()
    await reply
    await p.waitForTimeout(400)
    expect(await field.count()).toBe(0)
    expect(await p.locator('[data-result]').count()).toBe(0)
    expect(new URL(p.url()).hash).toBe(origin)
    expect(await draft.inputValue()).toBe('Kitchen garden')
  } finally { gate.resolve(); await p.context().close() }
}, 22_000)
