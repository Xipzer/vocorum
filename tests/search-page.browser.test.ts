// Search as Discord's, phone first: full screen with the field focused; from a server "Search in
// <server>" with Recent, Members, Channels, Media, Pins, Links, Files; from a channel an "in:"
// chip and Recent, Members, Media, Pins, Threads, Links, Files. Recent keeps past searches on this device,
// with individual removal and Clear all; Suggested channels say when they were last active. The monospace
// from:/in:/has: line is gone. An iPad's search stands beside the chat with its field in the panel.
// FOLD_SHOTS takes the phone in both themes.

import fs from 'node:fs'
import path from 'node:path'
import { AttachmentBuilder, ChannelType, type TextChannel } from 'discord.js'
import { leaps, watchLeaps } from './leaps-kit.ts'
import { afterAll, beforeAll, expect, test } from 'vitest'
import type { Page } from 'playwright-core'
import { appKeyboard, behaviour, MODES, ready, startFold, still, stills, type AppMode, type Fold, type Size } from './fold-kit.ts'
import { rewriteState, shownText, shownTexts, NO_CHAT } from './helpers.ts'
import { holdRow } from './hold-in-view.ts'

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
const historyKey = async (p: Page) => p.evaluate(async () => {
  const state = await (await fetch('/client/state')).json()
  return `recent-searches:${state.bot.id}:${state.device.id}:${state.me.id}`
})
const tabs = (p: Page) => p.locator('.search-tab').allInnerTexts()

// Each test of a phone or an iPad runs twice: in a browser's window, and as the iPhone and iPad app, where the
// keyboard lies over the page and the message box carries a transform (what his devices run).
const inBoth = (title: string, body: (app: AppMode, mode: string) => Promise<void>, timeout = 90_000) => { for (const [mode, app] of MODES) test.skipIf(!behaviour)(`${title} (as ${mode})`, () => body(app, mode), timeout) }

// From a channel's header; the server is that search with its channel taken off.
const IPAD = { width: 1376, height: 1032 }
async function open(from: 'server' | 'channel', { app = {}, theme = 'vocorum', recent = [], size = 'phone', id = f.demo.kimaki.id, motion = false }: { motion?: boolean; app?: AppMode; theme?: 'vocorum' | 'dark'; recent?: string[]; size?: Size; id?: string } = {}) {
  const p = await f.page(size, theme === 'dark' ? { theme: 'dark' } : {}, { touch: true, ...app, ...(motion && { motion }) })
  await f.go(p, `#/c/${id}`)
  if (recent.length) await p.evaluate(({ key, list }) => localStorage.setItem(key, JSON.stringify(list)), { key: await historyKey(p), list: recent })
  await p.locator('.chat-header [aria-label="Search messages"]:visible').first().tap()
  await field(p).waitFor()
  if (from === 'server') await p.getByRole('button', { name: 'Search the whole server' }).tap()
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
  expect(await shownText(p.locator('.search-place').first())).toMatch(/\n?Active (just now|\d+m ago)$/)
  await p.context().close()
}, 90_000)

inBoth('Recent: a search is kept on this device, individual removal, and Clear all', async (app) => {
  const p = await open('server', { app })
  await field(p).fill('flamingo')
  await p.locator('.result', { hasText: 'flamingo' }).first().waitFor()
  await field(p).press('Enter')
  await field(p).fill('heron')
  await field(p).press('Enter')
  await field(p).fill('')
  expect(await shownTexts(p.locator('.search-recent-text'))).toEqual(['heron', 'flamingo'])
  expect(await p.evaluate(key => localStorage.getItem(key), await historyKey(p))).toBe('["heron","flamingo"]')
  // Picking one searches it again.
  await p.locator('.search-recent-text', { hasText: 'flamingo' }).click()
  expect(await field(p).inputValue()).toBe('flamingo')
  await p.locator('.result', { hasText: 'flamingo' }).first().waitFor()
  await field(p).fill('')
  // On touch the row has Remove once, as its quick button (the most used action stands on the
  // row); a hold on it offers Remove From Recent too, and searches nothing.
  expect(await p.getByRole('button', { name: 'Remove heron' }).count()).toBe(1)
  await holdRow(p.locator('.search-recent', { hasText: 'heron' }))
  const remove = p.locator('.sheet[role=menu]').getByRole('menuitem', { name: 'Remove from Recent', exact: true })
  await remove.waitFor()
  expect(await shownTexts(p.locator('.search-recent-text'))).toEqual(['heron', 'flamingo'])
  expect(await field(p).inputValue()).toBe('')
  await remove.click()
  // A menu's choice runs once the Back that closes the menu has landed (Sheet.tsx), a moment later.
  await expect.poll(() => shownTexts(p.locator('.search-recent-text'))).toEqual(['flamingo'])
  await p.getByRole('button', { name: 'Clear all' }).click()
  expect(await p.locator('.search-recent').count()).toBe(0)
  expect(await p.evaluate(key => localStorage.getItem(key), await historyKey(p))).toBe('[]')
  await p.getByRole('button', { name: 'Undo', exact: true }).click()
  await expect.poll(() => shownTexts(p.locator('.search-recent-text'))).toEqual(['flamingo'])
  await p.context().close()
}, 90_000)

inBoth('Members and Channels narrow as he types; a person searches from: them, a channel scopes to it', async (app) => {
  const p = await open('server', { app })
  await p.getByRole('tab', { name: 'Channels' }).click()
  await field(p).fill('webs')
  expect(await shownTexts(p.locator('.search-place b'))).toEqual(['website'])
  await p.locator('.search-place', { hasText: 'website' }).click()
  await p.locator('.search-chip', { hasText: '#website' }).waitFor()
  expect(await tabs(p)).toEqual(['Members', 'Media', 'Pins', 'Threads', 'Links', 'Files'])
  // Links in that channel: the hub's has:link there.
  await p.getByRole('tab', { name: 'Links' }).click()
  await p.locator('.find-row', { hasText: 'https://example.com/flamingo' }).waitFor()
  expect(await p.locator('.find-row').count()).toBe(1)
  // Members: a pick narrows to what they wrote.
  await p.getByRole('tab', { name: 'Members' }).click()
  await p.locator('.search-head', { hasText: /^(Members|Online) — \d+$/ }).first().waitFor()
  // The machine's bot under its machine's name, as in the channel's Members (memberName). A phone
  // shows them as the member list's rows in group cards (MEM-002).
  await p.locator(':is(.search-place, .member-card .member)', { hasText: /Workstation/ }).first().tap()
  expect(await field(p).inputValue()).toMatch(/^from:kimaki $/i)
  expect(await p.getByRole('tab', { name: /^Messages/ }).getAttribute('aria-selected')).toBe('true')
  await p.locator('.result', { hasText: 'flamingo docs' }).waitFor()
  expect(await p.locator('.result', { hasText: 'migration finished' }).count()).toBe(0)
  await p.context().close()
}, 90_000)

inBoth('from a channel: an in: chip, the channel tabs, and the whole server where the channel has nothing', async (app) => {
  const p = await open('channel', { app })
  await p.locator('.search-chip', { hasText: '#kimaki' }).waitFor()
  expect(await tabs(p)).toEqual(['Members', 'Media', 'Pins', 'Threads', 'Links', 'Files'])
  await p.getByRole('tab', { name: 'Threads' }).click()
  await p.locator('.search-place', { hasText: 'Fix footer on short turns' }).waitFor()
  // Words search messages in the channel only (Threads, picked, lists the threads named so).
  await field(p).fill('flamingo')
  await p.getByRole('tab', { name: /^Messages/ }).click()
  await p.locator('.result', { hasText: 'migration finished' }).waitFor()
  expect(await p.locator('.result', { hasText: 'flamingo docs' }).count()).toBe(0)
  // Nothing in the channel: one press looks in the whole server, for the same words.
  await field(p).fill('flamingo docs')
  await p.locator('.empty', { hasText: 'No results' }).getByRole('button', { name: 'Search the whole server' }).tap()
  await p.locator('.result', { hasText: 'flamingo docs' }).waitFor()
  expect([await p.locator('.search-chip').count(), await field(p).inputValue()]).toEqual([0, 'flamingo docs'])
  await p.context().close()
}, 90_000)

inBoth('from a channel: the field’s × clears the words, then the channel', async (app) => {
  const p = await open('channel', { app })
  await field(p).fill('flamingo')
  await p.locator('.result', { hasText: 'migration finished' }).waitFor()
  // One × for the field: the words first, then the channel.
  await p.getByRole('button', { name: 'Clear search' }).click()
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

for (const [device, size, flags] of [
  ['desktop', 'desktop', {}],
  ['tablet browser', IPAD, { touch: true }],
  ['tablet app', IPAD, { touch: true, ios: true }],
] as const) test.skipIf(!behaviour)(`${device}: Tab and Shift+Tab move the quick switcher selection without interrupting typing`, async () => {
  const p = await f.page(size, {}, flags)
  try {
    await f.go(p, `#/c/${f.demo.kimaki.id}`)
    const draft = p.locator('.composer textarea').first()
    await draft.fill('Unsent in the first channel')
    await p.keyboard.press('Control+k')
    const dialog = p.getByRole('dialog', { name: 'Quick switcher' })
    const picked = dialog.getByRole('option', { selected: true })
    await dialog.getByRole('combobox').waitFor()
    const labels = await shownTexts(dialog.getByRole('option'))
    expect(labels.length).toBeGreaterThan(1)
    await p.keyboard.press('Tab')
    expect(await shownText(picked)).toBe(labels[1])
    await p.keyboard.press('Shift+Tab')
    expect(await shownText(picked)).toBe(labels[0])
    await p.keyboard.press('Shift+Tab')
    expect(await shownText(picked)).toBe(labels.at(-1))
    await p.keyboard.type('@kimaki')
    expect(await picked.innerText()).toContain('BOT')
    await p.keyboard.press('Escape')
    await dialog.waitFor({ state: 'hidden' })
    expect(await draft.inputValue()).toBe('Unsent in the first channel')
  } finally { await p.context().close() }
}, 90_000)

test.skipIf(!behaviour)('scope: a server search asks only that server; Ctrl+F this channel, Ctrl+Shift+F everywhere, Ctrl+, Settings', async () => {
  const p = await f.page('desktop')
  const asked: URLSearchParams[] = []
  p.on('request', (r) => { if (r.url().includes('/client/search?')) asked.push(new URL(r.url()).searchParams) })
  await f.go(p, `#/c/${f.demo.kimaki.id}`)
  await p.locator('.composer textarea').first().waitFor()
  await p.keyboard.press('Control+f')
  await p.locator('.search-chip', { hasText: '#kimaki' }).waitFor()
  await field(p).fill('flamingo in:website ')
  await p.getByRole('tab', { name: 'Messages (0)' }).waitFor()
  expect(asked.at(-1)?.get('channel_id')).toBe(f.demo.kimaki.id)
  await p.keyboard.press('Escape')
  await p.keyboard.press('Control+Shift+F')
  await field(p).fill('flamingo')
  // The outlines of what loads stand in the boxes of results, so a box alone says nothing yet.
  await expect.poll(() => asked.at(-1)?.get('q')).toBe('flamingo')
  await p.locator('.result', { hasText: 'flamingo' }).first().waitFor()
  expect(asked.at(-1)?.has('guild_id')).toBe(false)
  expect(asked.at(-1)?.has('channel_id')).toBe(false)
  await p.keyboard.press('Escape')
  // The header's "Search <server>": that server's channels only.
  await p.locator('.search-field').click()
  await field(p).fill('flamingo')
  // The page before the first word shows and asks for the newest pictures (has:media), so neither a box nor the last question says enough.
  await expect.poll(() => asked.findLast((q) => q.get('q') === 'flamingo')?.get('guild_id')).toBe(f.demo.kimaki.guildId)
  await p.locator('.result', { hasText: 'flamingo' }).first().waitFor()
  await p.keyboard.press('Escape')
  await p.keyboard.press('Control+,')
  await p.getByRole('heading', { name: 'My Account' }).first().waitFor()
  await p.context().close()
}, 90_000)

test.skipIf(!behaviour)('on an older hub, the channel still limits the search through in:', async () => {
  const p = await f.page('desktop')
  try {
    await rewriteState(p, (state) => ({ ...state, features: state.features.filter((s) => s !== 'search-scope' && s !== 'search-tools') }))
    await f.go(p, `#/c/${f.demo.website.id}`)
    await p.keyboard.press('Control+f')
    await field(p).fill('flamingo')
    await p.locator('.result', { hasText: 'flamingo docs' }).waitFor()
    expect(await p.locator('.result').count()).toBe(1)
    await p.getByRole('button', { name: 'Sort', exact: true }).click()
    await p.getByRole('menuitemradio', { name: 'Oldest' }).waitFor()
    expect(await p.getByRole('menuitemradio', { name: 'Most Relevant' }).count()).toBe(0)
    await p.keyboard.press('Escape')
    await p.getByRole('button', { name: 'Filters', exact: true }).click()
    await p.getByRole('dialog', { name: 'Filters' }).waitFor()
    expect(await p.getByLabel('Author Type').count()).toBe(0)
  } finally { await p.context().close() }
}, 90_000)

inBoth('filters: typing from:, in: or has: suggests values; the options button starts one; Retry after an error', async (app) => {
  const p = await open('server', { app })
  await field(p).fill('from:own')
  await p.locator('.search-suggest .search-place', { hasText: 'owner' }).click()
  expect(await field(p).inputValue()).toBe('from:owner ')
  await field(p).fill('flamingo in:web')
  await p.locator('.search-suggest .search-place', { hasText: '#website' }).click()
  expect(await field(p).inputValue()).toBe('flamingo in:website ')
  await p.locator('.result', { hasText: 'flamingo docs' }).waitFor()
  expect(await p.locator('.result').count()).toBe(1)
  await field(p).fill('has:li')
  expect(await shownTexts(p.locator('.search-suggest .search-place b'))).toEqual(['link'])
  await field(p).fill('')
  await p.getByRole('button', { name: 'Search options' }).click()
  await p.locator('.sheet').getByText('Pinned').click()
  // The choice runs once the sheet's Back has landed, which WebKit takes a turn longer to do.
  await expect.poll(() => field(p).inputValue()).toBe('pinned:true ')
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
  expect(await shownTexts(p.locator('.search-head'))).toEqual(['from:'])
  // Each person as Discord's row: their picture, display name, then username.
  const row = p.locator('.search-suggest .search-place', { hasText: 'owner' }).first()
  expect(await row.locator('.avatar').count()).toBe(1)
  expect(await shownText(row.locator('b'))).toBe('owner')
  expect(await shownText(row.locator('.search-sub'))).toBe('owner')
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
inBoth('an iPad: search opens as a whole page with its field in it, focused, and what is typed there is searched', async (app) => {
  const p = await open('channel', { app, size: IPAD })
  await expect.poll(() => p.evaluate(() => document.activeElement?.getAttribute('aria-label'))).toBe('Search messages')
  const panel = (await p.locator('.side-panel.search-panel').boundingBox())!, typed = (await field(p).boundingBox())!
  expect(typed.x >= panel.x && typed.x + typed.width <= panel.x + panel.width && typed.y >= panel.y).toBe(true)
  // The panel is the whole window (Panels.tsx panelForm; tests/ipad-search has its numbers); its tabs are under the field.
  expect([panel.x, panel.y, panel.width, panel.height]).toEqual([0, 0, IPAD.width, IPAD.height])
  expect((await p.locator('.search-tabs').boundingBox())!.y).toBeGreaterThanOrEqual(typed.y + typed.height)
  await field(p).fill('flamingo')
  await p.locator('.search-panel .result', { hasText: 'migration finished' }).waitFor()
  // A page is left by its Back.
  await p.locator('.search-panel > .panel-head > .panel-back').tap()
  await p.locator('.search-panel').waitFor({ state: 'detached' })
  await p.context().close()
}, 90_000)

test.skipIf(!behaviour)('a direct message: its header search is "Search in @name", scoped to that conversation', async () => {
  const p = await f.page('desktop')
  await f.go(p, NO_CHAT)
  const dm = await p.evaluate(() => fetch('/client/dms', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ machine: 'workstation' }) }).then((r) => r.json() as Promise<{ id: string }>))
  const asked: URLSearchParams[] = []
  p.on('request', (r) => { if (r.url().includes('/client/search?')) asked.push(new URL(r.url()).searchParams) })
  await f.go(p, `#/c/${dm.id}`)
  await p.locator('.chat-header').getByRole('button', { name: 'Search messages' }).first().click()
  expect(await field(p).getAttribute('placeholder')).toMatch(/^Search in @\S/)
  expect(await p.locator('.search-chip').count()).toBe(0)
  await field(p).fill('hello')
  await expect.poll(() => asked.at(-1)?.get('q')).toBe('hello')
  expect(asked.at(-1)?.get('channel_id')).toBe(dm.id)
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

test.skipIf(!behaviour)('desktop filters preserve quoted words, scope and the uncommitted query on Cancel', async () => {
  const p = await desk()
  const openFilters = () => p.getByRole('button', { name: 'Filters', exact: true }).click()
  const dialog = p.getByRole('dialog', { name: 'Filters' })
  const original = '"flamingo docs" in:"website"'
  try {
    await field(p).fill(original)
    await openFilters()
    await dialog.getByRole('button', { name: 'Clear Filters' }).click()
    await dialog.getByRole('button', { name: 'Cancel' }).click()
    await dialog.waitFor({ state: 'detached' })
    expect(await field(p).inputValue()).toBe(original)
    await openFilters()
    await dialog.getByLabel('In', { exact: true }).selectOption('kimaki')
    await dialog.getByLabel('Has', { exact: true }).selectOption('link')
    await dialog.getByLabel('Author Type').selectOption('bot')
    await dialog.getByRole('button', { name: 'Add date' }).click()
    await dialog.getByLabel('Date comparison').selectOption('after')
    await dialog.getByLabel('Message date').fill('2000-01-01')
    await dialog.getByRole('button', { name: 'Apply Filters' }).click()
    await dialog.waitFor({ state: 'detached' })
    const query = await field(p).inputValue()
    for (const s of ['"flamingo docs"', 'in:website', 'in:kimaki', 'has:link', 'author:bot', 'after:2000-01-01']) expect(query).toContain(s)
    await p.locator('.search-panel .result mark', { hasText: 'flamingo docs' }).waitFor()
    await openFilters()
    await dialog.getByRole('button', { name: 'Clear Filters' }).click()
    await dialog.getByRole('button', { name: 'Apply Filters' }).click()
    await dialog.waitFor({ state: 'detached' })
    expect(await field(p).inputValue()).toBe('"flamingo docs"')
  } finally { await p.context().close() }
}, 30_000)

test.skipIf(!behaviour)('desktop search stays editable and dismissible when a result replaces the chat header', async () => {
  const p = await desk()
  expect(await field(p).count()).toBe(1)
  await expect.poll(() => p.evaluate(() => document.activeElement?.getAttribute('aria-label'))).toBe('Search messages')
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
  await p.locator('.search-panel .result', { hasText: 'flamingo docs' }).first().click()
  await p.locator('.chat .message', { hasText: 'flamingo docs' }).first().waitFor()
  await p.keyboard.press('Control+f')
  expect(await field(p).evaluate(el => el === document.activeElement)).toBe(true)
  expect(await field(p).inputValue()).toBe('flamingo')
  await p.setViewportSize({ width: 900, height: 800 })
  await field(p).click({ timeout: 2500 })
  await p.getByRole('button', { name: 'Clear search' }).click()
  expect(await field(p).inputValue()).toBe('')
  await field(p).fill('new words')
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

// Before, with a long channel as the scope, the in: chip took the whole field; what he typed sat in a few
// pixels after it (only the caret showed), Search was clipped, there were two ×, and the tabs began at Members, chosen,
// with his words' messages under it. As Discord's: one line that scrolls (the chip goes off to the left as he types),
// one × for the field, the placeholder whole, and Messages (n) first and chosen once he types.
const LONG = 'sample-starlake-observatory-weather-logs-archive'
let long: TextChannel | undefined
const longChannel = async () => {
  long ??= (await f.demo.kimaki.guild.channels.create({ name: LONG, type: ChannelType.GuildText, parent: f.demo.kimaki.parentId })) as TextChannel
  return long.id
}
// What of the field's input is drawn: the input's box cut by every box around it up to the field, in which the caret, the
// last characters before it and (empty) the placeholder must lie.
const seen = (p: Page, last = 8) =>
  field(p).evaluate((el: HTMLInputElement, last) => {
    const s = getComputedStyle(el), ctx = document.createElement('canvas').getContext('2d')!
    ctx.font = s.font
    const w = (t: string) => ctx.measureText(t).width
    const r = el.getBoundingClientRect()
    let left = r.left, right = r.right
    for (let a = el.parentElement; a; a = a.parentElement) {
      const b = a.getBoundingClientRect()
      left = Math.max(left, b.left), right = Math.min(right, b.right)
      if (a.matches('label')) break
    }
    const start = r.left + parseFloat(s.paddingLeft) + parseFloat(s.borderLeftWidth) - el.scrollLeft
    const at = el.selectionStart ?? el.value.length
    const caret = start + w(el.value.slice(0, at))
    return {
      caret: caret >= left - 0.5 && caret <= right + 0.5,
      lastChars: caret - w(el.value.slice(Math.max(0, at - last), at)) >= left - 0.5,
      placeholder: !el.value && start >= left - 0.5 && start + w(el.placeholder) <= right + 0.5 && el.scrollWidth <= el.clientWidth,
    }
  }, last)
const fieldButtons = (p: Page) => p.locator('.search-page-field button:not([aria-label="Search options"])').count()
const TYPED = 'flamingo migration notes 12345' // 30 characters

for (const [name, size] of [['a phone', 'phone'], ['the narrowest phone', { width: 320, height: 568 }], ['an iPad', IPAD]] as const)
  inBoth(`${name}, a long channel as the scope: Search shows whole, one ×, and 30 typed characters keep the caret and the last words in view`, async (app) => {
    const id = await longChannel()
    const p = await open('channel', { app, size, id })
    try {
      await p.locator('.search-chip', { hasText: LONG }).waitFor()
      if (app.ios && size !== IPAD) await appKeyboard(p, KEYBOARD)
      expect(await field(p).getAttribute('placeholder')).toBe('Search')
      await expect.poll(async () => (await seen(p)).placeholder, { message: 'the placeholder is drawn whole' }).toBe(true)
      expect(await fieldButtons(p), 'one × in the field').toBe(1)
      await field(p).pressSequentially(TYPED)
      expect(await field(p).inputValue()).toBe(TYPED)
      await expect.poll(() => seen(p)).toEqual({ caret: true, lastChars: true, placeholder: false })
      expect(await fieldButtons(p), 'one × in the field').toBe(1)
      // The one × clears the words, then the channel; Backspace in an empty field also takes the channel off.
      await p.getByRole('button', { name: 'Clear search' }).click()
      expect(await field(p).inputValue()).toBe('')
      await p.locator('.search-chip').waitFor()
      await field(p).press('Backspace')
      await expect.poll(() => p.locator('.search-chip').count()).toBe(0)
    } finally { await p.context().close() }
  }, 90_000)

inBoth('the tabs stand evenly, make room for the count in one move, and stay as he types on', async (app) => {
  const p = await open('channel', { app })
  const gaps = () => p.locator('.search-tab').evaluateAll((all) => all.slice(1).map((el, i) => Math.round(el.getBoundingClientRect().left - all[i]!.getBoundingClientRect().right)))
  const even = async () => { const all = await gaps(); return Math.max(...all) - Math.min(...all) }
  /** Every place the second tab is drawn at from now on. */
  const watch = () => p.evaluate(() => {
    const w = window as unknown as { __at: number[] }, first = !w.__at
    w.__at = []
    const look = () => {
      const at = document.querySelectorAll('.search-tab')[1]!.getBoundingClientRect().left
      if (at !== w.__at.at(-1)) w.__at.push(at)
      requestAnimationFrame(look)
    }
    if (first) look()
  })
  const seen = () => p.evaluate(() => (window as unknown as { __at: number[] }).__at)
  try {
    await p.route('**/client/search*', async (r) => { await new Promise((d) => setTimeout(d, 400)); await r.continue().catch(() => {}) })
    await field(p).fill('flamingo')
    await p.getByRole('tab', { name: 'Messages' }).waitFor()
    await expect.poll(even).toBeLessThanOrEqual(1)
    await watch()
    await expect.poll(async () => (await tabs(p))[0]).toBe('Messages (1)')
    await expect.poll(even).toBeLessThanOrEqual(1)
    const way = await seen()
    expect(way.every((at, i) => !i || at >= way[i - 1]!), way.join()).toBe(true)
    await watch()
    await field(p).fill('flaming')
    await p.waitForTimeout(1500)
    expect(await seen()).toHaveLength(1)
    // Where only the tab he is in is asked, Messages has no count, and no hole where one would be.
    await p.getByRole('tab', { name: 'Files' }).click()
    await field(p).fill('flam')
    await expect.poll(even).toBeLessThanOrEqual(1)
  } finally { await p.context().close() }
})

inBoth("with words typed, the first tab is Messages with its count, and it is chosen; then the channel's tabs in its page's order", async (app) => {
  const p = await open('channel', { app })
  try {
    expect((await tabs(p))[0]).toBe('Members')
    await field(p).fill('flamingo')
    await expect.poll(async () => (await tabs(p))[0]).toBe('Messages (1)')
    expect(await p.locator('.search-tab').first().getAttribute('aria-selected')).toBe('true')
    expect(await tabs(p)).toEqual(['Messages (1)', 'Members', 'Media', 'Pins', 'Threads', 'Links', 'Files'])
    await p.locator('.result', { hasText: 'migration finished' }).waitFor()
    // Members lists the people his words name, not messages.
    await p.getByRole('tab', { name: 'Members' }).click()
    expect(await p.locator('.result').count()).toBe(0)
    // Cleared, the channel's tabs again.
    await field(p).fill('')
    expect((await tabs(p))[0]).toBe('Members')
  } finally { await p.context().close() }
}, 90_000)

test.skipIf(!behaviour)('a computer: in the header’s field, a long channel as the scope keeps 30 typed characters and the caret in view, with one ×', async () => {
  const id = await longChannel()
  const p = await f.page('desktop')
  try {
    await f.go(p, `#/c/${id}`)
    await p.locator('.composer textarea').first().waitFor()
    await p.keyboard.press('Control+f')
    await p.locator('.search-chip', { hasText: LONG }).waitFor()
    await expect.poll(async () => (await seen(p)).placeholder, { message: 'the placeholder is drawn whole' }).toBe(true)
    expect(await fieldButtons(p)).toBe(1)
    await field(p).pressSequentially(TYPED)
    await expect.poll(() => seen(p)).toEqual({ caret: true, lastChars: true, placeholder: false })
    expect(await fieldButtons(p)).toBe(1)
    await p.getByRole('tab', { name: /^Messages \(\d+\)$/, selected: true }).waitFor()
    await p.locator('.search-toolbar').getByText(/^\d+ results?$/).waitFor()
  } finally { await p.context().close() }
}, 90_000)

// Stills: a phone as the app with the keyboard up, a long channel as the scope, empty and typing.
for (const theme of ['vocorum', 'dark'] as const)
  test.skipIf(!stills)(`stills: a long scope, empty and typing, phone as the app, ${theme} theme`, async () => {
    const id = await longChannel()
    const p = await f.page({ width: 440, height: 956 }, theme === 'dark' ? { theme: 'dark' } : {}, { touch: true, ios: true })
    await f.go(p, `#/c/${id}`)
    await p.locator('.chat-header [aria-label="Search messages"]:visible').first().tap()
    await field(p).waitFor()
    await appKeyboard(p, 336)
    await still(p, `search-long-empty-${theme}`)
    await field(p).pressSequentially('brief')
    await p.waitForTimeout(600)
    await still(p, `search-long-typing-${theme}`)
    await field(p).pressSequentially(' harbour notes resume wait')
    await p.waitForTimeout(600)
    await still(p, `search-long-typing30-${theme}`)
    await p.context().close()
    for (const [size, label] of [[IPAD, 'ipad'], ['desktop', 'desk']] as const) {
      const d = await f.page(size, theme === 'dark' ? { theme: 'dark' } : {}, size === 'desktop' ? {} : { touch: true, ios: true })
      await f.go(d, `#/c/${id}`)
      if (size === 'desktop') {
        await d.locator('.composer textarea').first().waitFor()
        await d.keyboard.press('Control+f')
      } else {
        await d.locator('.chat-header [aria-label="Search messages"]:visible').first().tap()
        await d.getByRole('tab', { name: 'Channels' }).click()
        await field(d).fill('starlake')
        await d.locator('.search-place', { hasText: LONG }).click()
      }
      await field(d).waitFor()
      await still(d, `search-long-empty-${label}-${theme}`)
      await field(d).pressSequentially(TYPED)
      await d.waitForTimeout(600)
      await still(d, `search-long-typing-${label}-${theme}`)
      await d.context().close()
    }
  }, 120_000)

inBoth('words he chose bring the field\'s line on in one glide, with the channel it starts with', async (app) => {
  const p = await open('channel', { app, id: await longChannel(), motion: true })
  try {
    await p.locator('.search-chip', { hasText: LONG }).waitFor()
    await p.getByRole('tab', { name: /Members/ }).first().tap()
    const owner = p.locator('.member-card button.member', { hasText: 'owner' })
    await owner.waitFor()
    await p.waitForTimeout(600)
    await watchLeaps(p, '.search-line')
    await owner.tap()
    await expect.poll(() => p.locator('.search-line').evaluate((el) => el.scrollLeft)).toBeGreaterThan(20)
    await p.waitForTimeout(600)
    expect((await leaps(p)).found).toEqual([])
    await expect.poll(() => seen(p)).toMatchObject({ caret: true, lastChars: true })
  } finally { await p.context().close() }
}, 60_000)
