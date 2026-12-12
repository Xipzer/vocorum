// Search as Discord's, phone first: full screen with the field focused; from a server "Search in
// <server>" with Recent, Members, Channels, Media, Pins, Links, Files; from a channel an "in:"
// chip and Members, Media, Pins, Threads, Links, Files. Recent keeps past searches on this device,
// each with ×, and Clear all; Suggested channels say when they were last active. The monospace
// from:/in:/has: line is gone. An iPad's search stands beside the chat with its field in the panel.
// FOLD_SHOTS takes the phone in both themes.

import fs from 'node:fs'
import path from 'node:path'
import { AttachmentBuilder } from 'discord.js'
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { appKeyboard, behaviour, MODES, ready, startFold, still, stills, type AppMode, type Fold, type Size } from './fold-kit.ts'

let f: Fold
beforeAll(async () => {
  if (!ready) return
  f = await startFold()
  await f.demo.kimaki.send('The flamingo migration finished overnight.')
  await f.demo.website.send('A link to the flamingo docs: https://example.com/flamingo')
  const png = fs.readFileSync(path.resolve(import.meta.dirname, '../web/public/icon-192.png'))
  await f.demo.website.send({ content: 'Two pictures of the harbour', files: [new AttachmentBuilder(png, { name: 'harbour.png' }), new AttachmentBuilder(png, { name: 'pier.png' })] })
  await f.demo.kimaki.send({ content: 'release notes', files: [new AttachmentBuilder(Buffer.from('notes'), { name: 'release-notes.pdf' })] })
}, 120_000)
afterAll(async () => { if (f) await f.stop() })

const field = (p: Page) => p.getByRole('textbox', { name: 'Search messages' })
const tabs = (p: Page) => p.locator('.search-tab').allInnerTexts()

// Each test of a phone or an iPad runs twice: in a browser's window, and as the iPhone and iPad app, where the
// keyboard lies over the page and the message box carries a transform (what his devices run).
const inBoth = (title: string, body: (app: AppMode, mode: string) => Promise<void>, timeout = 90_000) => { for (const [mode, app] of MODES) test.skipIf(!behaviour)(`${title} (as ${mode})`, () => body(app, mode), timeout) }

// From the server (the Overview's search) or, on a phone, from a channel's header.
const IPAD = { width: 1376, height: 1032 }
async function open(from: 'server' | 'channel', { app = {}, theme = 'vocorum', recent = [], size = 'phone' }: { app?: AppMode; theme?: 'vocorum' | 'dark'; recent?: string[]; size?: Size } = {}) {
  const p = await f.page(size, theme === 'dark' ? { theme: 'dark' } : {}, { touch: true, ...app })
  await p.addInitScript((list) => localStorage.setItem('recent-searches', JSON.stringify(list)), recent)
  await f.go(p, from === 'server' ? '#/overview' : `#/c/${f.demo.kimaki.id}`)
  await p.locator('.chat-header [aria-label="Search messages"]:visible').first().tap()
  await field(p).waitFor()
  return p
}

inBoth('from a server: full screen, the field focused and named for the server, its tabs, no hint line', async (app) => {
  const p = await open('server', { app })
  const box = (await p.locator('.side-panel.search-panel').boundingBox())!
  expect([box.x, box.y, box.width, box.height]).toEqual([0, 0, 390, 844])
  await expect.poll(() => p.evaluate(() => document.activeElement?.getAttribute('aria-label'))).toBe('Search messages')
  expect(await field(p).getAttribute('placeholder')).toMatch(/^Search in /)
  expect(await tabs(p)).toEqual(['Recent', 'Members', 'Channels', 'Media', 'Pins', 'Links', 'Files'])
  expect(await p.locator('.tokens, .token').count()).toBe(0)
  // Suggested: the channels with something in them, each saying when.
  await p.locator('.search-head', { hasText: 'Suggested' }).waitFor()
  expect(await p.locator('.search-place').first().innerText()).toMatch(/\n?Active today$/)
  await p.context().close()
}, 90_000)

inBoth('Recent: a search is kept on this device, each with ×, and Clear all', async (app) => {
  const p = await open('server', { app })
  await field(p).fill('flamingo')
  await p.locator('.result', { hasText: 'flamingo' }).first().waitFor()
  await field(p).press('Enter')
  await field(p).fill('heron')
  await field(p).press('Enter')
  await field(p).fill('')
  expect(await p.locator('.search-recent-text').allInnerTexts()).toEqual(['heron', 'flamingo'])
  expect(await p.evaluate(() => localStorage.getItem('recent-searches'))).toBe('["heron","flamingo"]')
  // Picking one searches it again.
  await p.locator('.search-recent-text', { hasText: 'flamingo' }).click()
  expect(await field(p).inputValue()).toBe('flamingo')
  await p.locator('.result', { hasText: 'flamingo' }).first().waitFor()
  await field(p).fill('')
  await p.getByRole('button', { name: 'Remove heron' }).click()
  expect(await p.locator('.search-recent-text').allInnerTexts()).toEqual(['flamingo'])
  await p.getByRole('button', { name: 'Clear all' }).click()
  expect(await p.locator('.search-recent').count()).toBe(0)
  expect(await p.evaluate(() => localStorage.getItem('recent-searches'))).toBe('[]')
  await p.context().close()
}, 90_000)

inBoth('Members and Channels narrow as he types; a person searches from: them, a channel scopes to it', async (app) => {
  const p = await open('server', { app })
  await p.getByRole('tab', { name: 'Channels' }).click()
  await field(p).fill('webs')
  expect(await p.locator('.search-place b').allInnerTexts()).toEqual(['website'])
  await p.locator('.search-place', { hasText: 'website' }).click()
  await p.locator('.search-chip', { hasText: '#website' }).waitFor()
  expect(await tabs(p)).toEqual(['Members', 'Media', 'Pins', 'Threads', 'Links', 'Files'])
  // Links in that channel: the hub's has:link there.
  await p.getByRole('tab', { name: 'Links' }).click()
  await p.locator('.find-row', { hasText: 'https://example.com/flamingo' }).waitFor()
  expect(await p.locator('.find-row').count()).toBe(1)
  // Members: a pick narrows to what they wrote.
  await p.getByRole('tab', { name: 'Members' }).click()
  await p.locator('.search-head', { hasText: /^Members — \d+$/ }).waitFor()
  await p.context().close()
}, 90_000)

inBoth('from a channel: an in: chip, the channel tabs, and × widens it to the server', async (app) => {
  const p = await open('channel', { app })
  await p.locator('.search-chip', { hasText: '#kimaki' }).waitFor()
  expect(await tabs(p)).toEqual(['Members', 'Media', 'Pins', 'Threads', 'Links', 'Files'])
  await p.getByRole('tab', { name: 'Threads' }).click()
  await p.locator('.search-place', { hasText: 'Fix footer on short turns' }).waitFor()
  // Words search messages in the channel only.
  await field(p).fill('flamingo')
  await p.locator('.result', { hasText: 'migration finished' }).waitFor()
  expect(await p.locator('.result', { hasText: 'flamingo docs' }).count()).toBe(0)
  await p.getByRole('button', { name: 'Search the whole server' }).click()
  expect(await p.locator('.search-chip').count()).toBe(0)
  expect(await tabs(p)).toEqual(['Recent', 'Members', 'Channels', 'Media', 'Pins', 'Links', 'Files'])
  await p.context().close()
}, 90_000)

inBoth('Recent shows the newest Photos & Media; View all opens Media; Files lists the other files', async (app) => {
  const p = await open('server', { app })
  await p.locator('.search-head', { hasText: 'Photos & Media' }).waitFor()
  expect(await p.locator('.search-media-tile').count()).toBe(2)
  await p.getByRole('button', { name: 'View all' }).click()
  expect(await p.getByRole('tab', { name: 'Media' }).getAttribute('aria-selected')).toBe('true')
  await expect.poll(() => p.locator('.search-media-tile').count()).toBe(2)
  await p.getByRole('tab', { name: 'Files' }).click()
  await p.locator('.find-row', { hasText: 'release-notes.pdf' }).waitFor()
  // A hub that tells them apart (search-media) keeps pictures out of Files.
  expect(await p.locator('.find-row', { hasText: 'harbour' }).count()).toBe(0)
  await p.context().close()
}, 90_000)

test.skipIf(!behaviour)('scope: a server search asks only that server; Ctrl+F this channel, Ctrl+Shift+F everywhere, Ctrl+, Settings', async () => {
  const p = await f.page('desktop')
  const asked: string[] = []
  p.on('request', (r) => { if (r.url().includes('/client/search?')) asked.push(new URL(r.url()).searchParams.get('q') ?? '') })
  await f.go(p, `#/c/${f.demo.kimaki.id}`)
  await p.locator('.composer textarea').first().waitFor()
  await p.keyboard.press('Control+f')
  await p.locator('.search-chip', { hasText: '#kimaki' }).waitFor()
  await p.keyboard.press('Escape')
  await p.keyboard.press('Control+Shift+F')
  await field(p).fill('flamingo')
  await p.locator('.result').first().waitFor()
  expect(asked.at(-1)).toBe('flamingo')
  await p.keyboard.press('Escape')
  // The header's "Search <server>": that server's channels only.
  await p.locator('.search-field').click()
  await field(p).fill('flamingo')
  await p.locator('.result').first().waitFor()
  expect(asked.at(-1)).toMatch(/^flamingo( in:\d+)+$/)
  expect(asked.at(-1)).toContain(`in:${f.demo.kimaki.id}`)
  await p.keyboard.press('Escape')
  await p.keyboard.press('Control+,')
  await p.getByRole('heading', { name: 'My Account' }).first().waitFor()
  await p.context().close()
}, 90_000)

inBoth('filters: typing from:, in: or has: suggests values; the options button starts one; Retry after an error', async (app) => {
  const p = await open('server', { app })
  await field(p).fill('from:own')
  await p.locator('.search-suggest .search-place', { hasText: 'owner' }).click()
  expect(await field(p).inputValue()).toBe('from:owner ')
  await field(p).fill('in:web')
  await p.locator('.search-suggest .search-place', { hasText: '#website' }).click()
  expect(await field(p).inputValue()).toBe('in:website ')
  await field(p).fill('has:li')
  expect(await p.locator('.search-suggest .search-place b').allInnerTexts()).toEqual(['link'])
  await field(p).fill('')
  await p.getByRole('button', { name: 'Search options' }).click()
  await p.locator('.sheet').getByText('Pinned').click()
  expect(await field(p).inputValue()).toBe('pinned:true ')
  // A failed search says why and offers Retry, which asks again.
  let fail = true
  await p.route('**/client/search?*', (r) => (fail ? r.fulfill({ status: 500, body: 'Index busy' }) : r.continue()))
  await field(p).fill('flamingo')
  await p.locator('.search-error').getByRole('button', { name: 'Retry' }).waitFor()
  fail = false
  await p.locator('.search-error').getByRole('button', { name: 'Retry' }).click()
  await p.locator('.result', { hasText: 'flamingo' }).first().waitFor()
  await p.context().close()
}, 90_000)

inBoth('from a channel, typing from: lists the people once, each with picture, name and username: no empty Members group under them', async (app) => {
  const p = await open('channel', { app })
  await field(p).fill('from:')
  await p.locator('.search-suggest .search-place').first().waitFor()
  expect(await p.locator('.search-head').allInnerTexts()).toEqual(['from:'])
  // Each person as Discord's row: their picture, display name, then username.
  const row = p.locator('.search-suggest .search-place', { hasText: 'owner' }).first()
  expect(await row.locator('.avatar').count()).toBe(1)
  expect(await row.locator('b').innerText()).toBe('owner')
  expect(await row.locator('.search-sub').innerText()).toBe('owner')
  await p.context().close()
})

// With the keyboard up, the results end above it: scrolled to their end, the last one is read.
// In a browser's window the keyboard makes the window shorter, and the page with it. In the app the keyboard
// lies over the page and the window keeps its height: there the page itself must end at the keyboard.
// (Only the chat and a phone's sheets were told of the keyboard: a page outside the chat kept the whole
// screen, and what was at its foot stayed under the keyboard. keyboard.ts now gives the surface that holds
// the focused field the keyboard's room; tests/app-keyboard-room.browser.test.ts has Settings and a dialog.)
const KEYBOARD = 336
let ospreys = false
for (const [mode, app] of MODES) {
  test.skipIf(!behaviour)(`a phone, the keyboard up: scrolled to their end, the last result is read above the keyboard (as ${mode})`, async () => {
    if (!ospreys) for (let i = 1; i <= 12; i++) await f.demo.website.send(`Osprey count ${i}: two birds over the estuary at first light.`)
    ospreys = true
    await f.hub.search.flush()
    const p = await open('server', { app })
    try {
      await field(p).fill('osprey')
      await expect.poll(() => p.locator('.result').count()).toBe(12)
      if (app.ios) await appKeyboard(p, KEYBOARD)
      else await p.setViewportSize({ width: 390, height: 844 - KEYBOARD })
      const top = await p.evaluate((k) => innerHeight - k, app.ios ? KEYBOARD : 0)
      await p.waitForTimeout(300)
      await p.locator('.search-body').evaluate((el) => { el.scrollTop = el.scrollHeight })
      const last = await p.locator('.result').last().evaluate((el) => el.getBoundingClientRect().bottom)
      expect(last, 'the last result ends above the keyboard').toBeLessThanOrEqual(top + 0.5)
    } finally { await p.context().close() }
  }, 90_000)
}

// An iPad's header is the phone's (the name, and Search alone at its end): it has no field of its own for the
// panel to put its field in, so the panel keeps the field, as it does on a phone. (It was put in the header's
// hidden field: search opened beside the chat with its tabs and nothing to type in.)
inBoth('an iPad: search opens beside the chat with its field in the panel, focused, and what is typed there is searched', async (app) => {
  const p = await open('channel', { app, size: IPAD })
  await expect.poll(() => p.evaluate(() => document.activeElement?.getAttribute('aria-label'))).toBe('Search messages')
  const panel = (await p.locator('.side-panel.search-panel').boundingBox())!, typed = (await field(p).boundingBox())!
  expect(typed.x >= panel.x && typed.x + typed.width <= panel.x + panel.width && typed.y >= panel.y).toBe(true)
  // The panel stands beside the chat, which stays; its tabs are under the field.
  expect(panel.x).toBeGreaterThan(IPAD.width / 2)
  expect(await p.locator('.chat-header .chat-title').isVisible()).toBe(true)
  expect((await p.locator('.search-tabs').boundingBox())!.y).toBeGreaterThanOrEqual(typed.y + typed.height)
  await field(p).fill('flamingo')
  await p.locator('.search-panel .result', { hasText: 'migration finished' }).waitFor()
  // Its own close leaves search for the chat.
  await p.locator('.search-panel').getByRole('button', { name: /^Close/ }).tap()
  await p.locator('.search-panel').waitFor({ state: 'detached' })
  await p.context().close()
}, 90_000)

test.skipIf(!behaviour)('a direct message: its header search is "Search in @name", scoped to that conversation', async () => {
  const p = await f.page('desktop')
  await f.go(p, '#/overview')
  const dm = await p.evaluate(() => fetch('/client/dms', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ machine: 'workstation' }) }).then((r) => r.json() as Promise<{ id: string }>))
  const asked: string[] = []
  p.on('request', (r) => { if (r.url().includes('/client/search?')) asked.push(new URL(r.url()).searchParams.get('q') ?? '') })
  await f.go(p, `#/c/${dm.id}`)
  await p.locator('.chat-header').getByRole('button', { name: 'Search messages' }).first().click()
  expect(await field(p).getAttribute('placeholder')).toMatch(/^Search in @\S/)
  expect(await p.locator('.search-chip').count()).toBe(0)
  await field(p).fill('hello')
  await expect.poll(() => asked.at(-1)).toBe(`hello in:${dm.id}`)
  await p.context().close()
}, 90_000)

for (const theme of ['vocorum', 'dark'] as const)
  test.skipIf(!stills)(`stills: phone search, ${theme} theme`, async () => {
    const p = await open('server', { theme, recent: ['flamingo', 'deploy from:owner', 'has:link heron'] })
    await p.locator('.search-head', { hasText: 'Suggested' }).waitFor()
    await still(p, `search-server-${theme}`)
    await p.context().close()
    const c = await open('channel', { theme })
    await c.locator('.search-head', { hasText: /^Members/ }).waitFor()
    await still(c, `search-channel-${theme}`)
    await c.context().close()
  }, 90_000)

// A computer: one search field, the header's, as Discord's; the panel under it holds the results.
async function desk(theme: 'vocorum' | 'og' = 'vocorum') {
  const p = await f.page('desktop', theme === 'og' ? { theme: 'og' } : {})
  await f.go(p, `#/c/${f.demo.kimaki.id}`)
  await p.locator('.chat-header .search-field').click()
  await field(p).waitFor()
  return p
}

test.skipIf(!behaviour)('on a computer the header’s field is the one typed in; the panel shows only tabs and results', async () => {
  const p = await desk()
  expect(await field(p).count()).toBe(1)
  expect(await p.locator('.chat-header .header-search .search-page-field').count()).toBe(1)
  expect(await p.locator('.search-panel .search-page-field, .search-panel .panel-head:visible').count()).toBe(0)
  await expect.poll(() => p.evaluate(() => document.activeElement?.getAttribute('aria-label'))).toBe('Search messages')
  // It takes the header field's place and covers none of the header's buttons.
  const box = (await p.locator('.chat-header .search-page-field').boundingBox())!
  const buttons = await p.locator('.chat-header .chat-actions .icon-button:visible').evaluateAll((all) => all.filter((b) => !b.closest('.header-search')).map((b) => b.getBoundingClientRect().right))
  for (const right of buttons) expect(right).toBeLessThanOrEqual(box.x)
  expect(await p.locator('.chat-header .search-field').isVisible()).toBe(false)
  await field(p).fill('flamingo')
  await p.locator('.search-panel .result', { hasText: 'flamingo' }).first().waitFor()
  // Escape with a query closes search, and the keys are the chat's message box's again (as Discord's).
  await field(p).press('Escape')
  await p.locator('.search-panel').waitFor({ state: 'detached' })
  await p.keyboard.type('still here')
  await expect.poll(() => p.locator('.chat:not(.split) .composer textarea').inputValue()).toBe('still here')
  // Opened from the message box with Ctrl+F, Escape puts the caret back in it.
  await p.keyboard.press('Control+f')
  await field(p).press('Escape')
  await expect.poll(() => p.evaluate(() => document.activeElement === document.querySelector('.chat:not(.split) .composer textarea'))).toBe(true)
  await p.locator('.chat-header .search-field').click()
  await field(p).fill('flamingo')
  // Cleared, its × closes search.
  await p.getByRole('button', { name: 'Clear search' }).click()
  await p.getByRole('button', { name: 'Close search' }).click()
  await p.locator('.search-panel').waitFor({ state: 'detached' })
  expect(await p.locator('.chat-header .search-field').isVisible()).toBe(true)
  await p.context().close()
}, 60_000)

for (const theme of ['vocorum', 'og'] as const)
  test.skipIf(!stills)(`stills: computer search, ${theme} theme`, async () => {
    const p = await desk(theme)
    await field(p).fill('from:')
    await p.locator('.search-suggest .search-place').first().waitFor()
    await still(p, `search-desk-from-${theme}`)
    await field(p).fill('flamingo')
    await p.locator('.search-panel .result').first().waitFor()
    await still(p, `search-desk-results-${theme}`)
    await p.context().close()
  }, 90_000)
