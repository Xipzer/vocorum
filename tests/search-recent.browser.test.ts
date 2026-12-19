// Search on a phone opens on Recent, as Discord's iPhone app does (its Search: Recent chosen, then
// Suggested channels and Photos & Media), also from a channel's header, where the "in:" chip holds
// it to that channel: Recent comes before the channel page's tabs, its Photos & Media are that
// channel's, and Suggested names the other channels. Words put Messages in Recent's place.
// Synthetic messages on a test hub; the iPhone app, Discord Dark, both engines.
import fs from 'node:fs'
import path from 'node:path'
import { AttachmentBuilder } from 'discord.js'
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { ready, startFold, type Fold } from './fold-kit.ts'

let f: Fold
beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  const png = fs.readFileSync(path.resolve(import.meta.dirname, '../web/public/icon-192.png'))
  await f.demo.kimaki.send('The flamingo migration finished overnight.')
  await f.demo.website.send({ content: 'The harbour at dawn', files: [new AttachmentBuilder(png, { name: 'harbour.png' })] })
  await f.hub.search.flush()
}, 90_000)
afterAll(async () => { if (f) await f.stop() })

const tabs = (p: Page) => p.locator('.search-panel .search-tab').filter({ visible: true }).evaluateAll(els => els.map(e => (e.firstChild?.textContent ?? e.textContent ?? '').trim()))
const chosen = (p: Page) => p.locator('.search-panel .search-tab[aria-selected="true"]').first().innerText()

test.skipIf(!ready)("a phone: Search from a channel's header opens on Recent, with Suggested channels and that channel's Photos & Media", async () => {
  const p = await f.page({ width: 390, height: 844 }, { theme: 'dark' }, { touch: true, ios: true })
  try {
    await f.go(p, `#/c/${f.demo.website.id}`)
    await p.getByRole('button', { name: 'Search messages', exact: true }).filter({ visible: true }).first().tap()
    await p.locator('.search-chip', { hasText: '#website' }).waitFor()
    await p.locator('.search-panel .search-tab').first().waitFor()
    expect(await tabs(p)).toEqual(['Recent', 'Members', 'Media', 'Pins', 'Threads', 'Links', 'Files'])
    expect(await chosen(p)).toBe('Recent')
    await p.locator('.search-head', { hasText: 'Suggested' }).waitFor()
    const suggested = await p.locator('.search-place b').allInnerTexts()
    expect(suggested).toContain('kimaki')
    expect(suggested).not.toContain('website')
    await p.locator('.search-head', { hasText: 'Photos & Media' }).waitFor()
    await p.getByRole('button', { name: 'View all' }).tap()
    expect(await chosen(p)).toBe('Media')
    // Words: Messages in Recent's place, and chosen.
    await p.getByRole('tab', { name: 'Recent' }).tap()
    await p.getByRole('textbox', { name: 'Search messages' }).fill('harbour')
    await expect.poll(() => tabs(p)).toEqual(['Messages', 'Members', 'Media', 'Pins', 'Threads', 'Links', 'Files'])
    expect(await chosen(p)).toMatch(/^Messages/)
  } finally { await p.context().close() }
}, 60_000)
