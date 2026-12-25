// Search on a phone, as Discord's iPhone app has it: a server's opens on Recent (Suggested channels and threads,
// Photos & Media); a channel's, from its header, opens on Members, with the "in:" chip and no Recent. Words put
// Messages first.
// Synthetic messages on a test hub; the iPhone app, Discord Dark, both engines.
import fs from 'node:fs'
import path from 'node:path'
import { AttachmentBuilder } from 'discord.js'
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { ready, startFold, type Fold } from './fold-kit.ts'

const THREAD = 'Pictures of the harbour'
let f: Fold
beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  const png = fs.readFileSync(path.resolve(import.meta.dirname, '../web/public/icon-192.png'))
  await f.demo.kimaki.send('The flamingo migration finished overnight.')
  await f.demo.website.send({ content: 'The harbour at dawn', files: [new AttachmentBuilder(png, { name: 'harbour.png' })] })
  await (await f.demo.website.threads.create({ name: THREAD })).send('Six pictures so far.')
  await f.hub.search.flush()
}, 90_000)
afterAll(async () => { if (f) await f.stop() })

const tabs = (p: Page) => p.locator('.search-panel .search-tab').filter({ visible: true }).evaluateAll(els => els.map(e => (e.firstChild?.textContent ?? e.textContent ?? '').trim()))
const chosen = (p: Page) => p.locator('.search-panel .search-tab[aria-selected="true"]').first().innerText()

test.skipIf(!ready)("a phone: Search from a channel's header opens on its Members, the whole server's on Recent, with its threads among the channels", async () => {
  const p = await f.page({ width: 390, height: 844 }, { theme: 'dark' }, { touch: true, ios: true })
  try {
    await f.go(p, `#/c/${f.demo.website.id}`)
    await p.getByRole('button', { name: 'Search messages', exact: true }).filter({ visible: true }).first().tap()
    await p.locator('.search-chip', { hasText: '#website' }).waitFor()
    await p.locator('.search-panel .search-tab').first().waitFor()
    expect(await tabs(p)).toEqual(['Members', 'Media', 'Pins', 'Threads', 'Links', 'Files'])
    expect(await chosen(p)).toBe('Members')
    await p.getByRole('button', { name: 'Search the whole server' }).tap()
    await expect.poll(() => chosen(p)).toBe('Recent')
    await p.locator('.search-head', { hasText: 'Suggested' }).waitFor()
    // Whatever was active last, a channel or a thread, and when.
    expect(await p.locator('.search-place b').allInnerTexts()).toEqual([THREAD, 'website', 'kimaki'])
    expect(await p.locator('.search-place .search-sub').first().innerText()).toMatch(/^Active (just now|\d+m ago)$/)
    await p.locator('.search-head', { hasText: 'Photos & Media' }).waitFor()
    await p.getByRole('button', { name: 'View all' }).tap()
    expect(await chosen(p)).toBe('Media')
    // Words: Messages in Recent's place, and chosen.
    await p.getByRole('tab', { name: 'Recent' }).tap()
    await p.getByRole('textbox', { name: 'Search messages' }).fill('harbour')
    await expect.poll(() => tabs(p)).toEqual(['Messages', 'Members', 'Channels', 'Media', 'Pins', 'Links', 'Files'])
    expect(await chosen(p)).toMatch(/^Messages/)
    // A thread is found by its name there too, and a tap opens it.
    await p.getByRole('tab', { name: 'Channels' }).tap()
    await expect.poll(() => p.locator('.search-place b').allInnerTexts()).toEqual([THREAD])
    await p.locator('.search-place').tap()
    await p.locator('.chat-header .chat-title', { hasText: THREAD }).first().waitFor()
  } finally { await p.context().close() }
}, 60_000)
