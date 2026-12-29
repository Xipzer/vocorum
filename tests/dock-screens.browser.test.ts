// The screens of docked chats (web/src/dock) over a stand-in for the app: what each state shows, what a press gives the
// app, and that nothing of a chat leaves the page's memory. FOLD_SHOTS=after takes a picture of every screen instead.

import fs from 'node:fs'
import path from 'node:path'
import type { Browser, BrowserContextOptions, Page } from 'playwright-core'
import { chromium } from 'playwright-core'
import { webkit } from 'playwright-webkit'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { Hub } from '../src/hub.ts'
import { engine, executablePath, ready, shots, signedContext, stage, webDir, webkitRun } from './fold-kit.ts'
import { KEEP_OUTSIDE, LOGIN, pairedDevice, startTestHub, visit } from './helpers.ts'
import type { Said } from '../web/src/dock/shapes.ts'
import { calls, change, dock, fake, LINK, list, mac, news, refuse, samsMac, samsPc, standIn, type Fake } from './dock-kit.ts'

let t: Awaited<ReturnType<typeof startTestHub>>
let owner: Awaited<ReturnType<typeof pairedDevice>>
let browser: Browser

beforeAll(async () => {
  if (!ready) return
  process.env['VOCORUM_DOCK'] = '1'
  t = await startTestHub({ extensions: [] }); await t.hub.stop(); t.hub = new Hub({ paths: t.paths, config: t.config, port: 0, webDir, extensions: [] }); await t.hub.start()
  owner = await pairedDevice(t.hub)
  browser = (engine === 'webkit' ? await webkit.launch({ executablePath: webkitRun }) : await chromium.launch({ executablePath })) as Browser
}, 60_000)
afterAll(async () => { delete process.env['VOCORUM_DOCK']; if (ready) { await browser?.close(); await t.cleanup() } })

const DESK: BrowserContextOptions = { viewport: { width: 1200, height: 800 } }
const PHONE: BrowserContextOptions = { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 }

async function open(is: Fake, { shape = DESK, platform = 'macos', features = ['dock', 'step-up'], at = '#/x/docked', asks = [] as unknown[] } = {}): Promise<Page> {
  const context = await browser.newContext({ colorScheme: process.env['FOLD_LIGHT'] ? 'light' : 'dark', reducedMotion: 'reduce', ...shape, extraHTTPHeaders: { 'tailscale-user-login': LOGIN }, serviceWorkers: 'block' })
  await signedContext(context, owner.cookie!, owner.origin)
  if (process.env['FOLD_LIGHT']) await context.addInitScript(() => localStorage.setItem('theme', 'light'))
  await context.addInitScript(standIn(is))
  await context.route('**/app/info', (route) => route.fulfill({ json: { version: '0.2.97', platform, paired: true, signedOut: false, origin: owner.origin, device: 'laptop', pendingLink: null, features } }))
  await context.route('**/client/docks/asks', (route) => route.fulfill({ json: { asks } }))
  const page = await context.newPage(); page.setDefaultTimeout(10_000)
  await visit(page, `${owner.origin}/#/channels`)
  if (asks.length) return page
  await page.getByRole('button', { name: 'Direct messages' }).click()
  if (at !== '#/dms') await page.evaluate((at) => { location.hash = at }, at)
  return page
}
const shot = async (page: Page, name: string) => {
  if (!stage) return
  fs.mkdirSync(shots, { recursive: true })
  await page.waitForTimeout(250)
  await page.screenshot({ path: path.join(shots, `${name}.png`) })
}
const row = (page: Page, name: string) => page.locator('.dock-list .channel', { hasText: name })

const at = Date.now() - 40 * 60_000
const words = (messages: Said['messages'], lines: Said['lines'] = [], more = false): Said => ({ messages, lines, more })
const SAID = words([
  { id: 'm1', device: samsMac.id, mine: false, text: 'Did the keys arrive?', at, copiedFrom: null },
  { id: 'm2', device: mac.id, mine: true, text: 'Yes, this morning. The spare one is with the neighbour \u{1F511}', at: at + 60_000, copiedFrom: null },
  { id: 'm3', device: samsMac.id, mine: false, text: 'Good. This is the place: https://example.com/a.png', at: at + 120_000, copiedFrom: null },
], [{ line: 'docked', at: at - 60_000, device: samsMac.id, name: samsMac.name, mine: false, by: null }])
const told = (page: Page) => page.getByRole('button', { name: 'Start writing' }).click()

test.skipIf(!ready)('an app or a hub without them shows nothing of docked chats', async () => {
  const page = await open(fake(), { features: ['step-up'], at: '#/dms' })
  await page.getByText('No direct messages yet').waitFor()
  expect(await page.getByText('Docked chats').count()).toBe(0)
  await page.context().close()
}, 60_000)

test.skipIf(!ready)('locked: one press unlocks, a refused one leaves them locked, and locking takes every word off the page', async () => {
  const page = await open(fake({ open: false, unlock: 'refused', list: list([dock({ label: 'Sam' })]), said: { 'dock-sam': SAID } }))
  await page.getByText('Docked chats are locked').waitFor()
  await shot(page, '01-locked')
  await page.getByRole('button', { name: 'Unlock' }).click()
  await expect.poll(() => calls(page)).toEqual([['dock_unlock']])
  await page.getByText('Docked chats are locked').waitFor()
  await change(page, { unlock: 'open' })
  await page.getByRole('button', { name: 'Unlock' }).click()
  await row(page, 'Sam').click()
  await page.getByText('Did the keys arrive?').waitFor()
  await news(page, { kind: 'shut' })
  await page.getByText('Docked chats are locked').waitFor()
  expect(await page.locator('body').innerText()).not.toMatch(/keys arrive|Sam/)
  await page.context().close()
}, 60_000)

test.skipIf(!ready)('Lock now locks in the press itself, and a lock takes an open menu with its name along', async () => {
  const page = await open(fake({ list: list([dock({ label: 'Sam' })]), said: { 'dock-sam': SAID } }))
  await row(page, 'Sam').click()
  await page.locator('.dock-messages .message', { hasText: 'Did the keys arrive?' }).click({ button: 'right' })
  const item = page.getByRole('menuitem', { name: 'Delete on this device' })
  await item.waitFor()
  await news(page, { kind: 'shut' })
  await item.waitFor({ state: 'detached' })
  await change(page, { open: true })
  await page.getByRole('button', { name: 'Unlock' }).click()
  await page.getByText('Did the keys arrive?').waitFor()
  expect(await item.count()).toBe(0)
  // A menu waits for the page's way back before it does what was pressed: a lock waits for nothing.
  await page.evaluate(() => { history.back = () => {} })
  await page.getByRole('button', { name: 'Docked chats menu' }).click()
  await page.getByRole('menuitem', { name: 'Lock now' }).click()
  await page.getByText('Docked chats are locked').waitFor()
  await page.context().close()
}, 60_000)

test.skipIf(!ready)('the first time on Windows says what a lost hub costs; a key that is gone asks before anything is deleted', async () => {
  const first = await open(fake({ open: false, made: false }), { platform: 'windows' })
  await first.getByText('if the hub is lost or moved, this computer starts again', { exact: false }).waitFor()
  await shot(first, '02-first')
  await first.context().close()
  const page = await open(fake({ open: false, unlock: 'gone' }))
  await page.getByRole('button', { name: 'Unlock' }).click()
  await page.getByText('can’t be opened any more', { exact: false }).waitFor()
  await shot(page, '03-gone')
  await page.getByRole('button', { name: 'Start again' }).click()
  await page.getByRole('alertdialog').waitFor()
  await page.keyboard.press('Escape')
  await page.getByRole('alertdialog').waitFor({ state: 'detached' })
  expect(await calls(page)).toEqual([['dock_unlock']])
  await page.getByRole('button', { name: 'Start again' }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: 'Start again' }).click()
  await expect.poll(() => calls(page)).toEqual([['dock_unlock'], ['dock_start_anew']])
  await page.context().close()
}, 60_000)

test.skipIf(!ready)('a computer that cannot confirm shows the number to type, and takes it back', async () => {
  const page = await open(fake({ open: false }), { platform: 'linux' })
  await page.getByText('Docked chats are locked').waitFor()
  await news(page, { kind: 'digits', digits: '47', seconds: 120, for: 'unlock' })
  await page.getByRole('dialog', { name: 'Confirm to unlock' }).getByText('47').waitFor()
  await shot(page, '04-digits')
  await news(page, { kind: 'digits', digits: null, seconds: null, for: null })
  await expect.poll(() => page.getByRole('dialog').count()).toBe(0)
  await page.context().close()
}, 60_000)

test.skipIf(!ready)('inviting: the facts first, then the link; when they opened it, the code is next', async () => {
  const page = await open(fake())
  await page.getByText('No docked chat open').waitFor()
  await shot(page, '05-none')
  await page.locator('.dock-step').getByRole('button', { name: 'Invite someone' }).click()
  await page.getByText('each of you can see the other’s internet address', { exact: false }).waitFor()
  await shot(page, '06-invite')
  expect(await calls(page)).toEqual([])
  await page.getByRole('button', { name: 'Make a link' }).click()
  await page.getByText(LINK).waitFor()
  await shot(page, '07-link')
  await change(page, { list: list([dock({ id: 'dock-new', compared: false, state: 'waiting for the code', devices: [] })]) })
  await page.getByText('Now compare a code').waitFor()
  expect(await page.getByRole('dialog').count()).toBe(0)
  await shot(page, '08-compare-start')
  await page.getByRole('button', { name: 'Start', exact: true }).click()
  await expect.poll(() => calls(page)).toEqual([['invite', {}], ['compare', { dock: 'dock-new' }]])
  await page.context().close()
}, 60_000)

test.skipIf(!ready)('on an iPad one press puts in the link that was copied', async () => {
  const page = await open(fake(), { shape: { ...DESK, hasTouch: true, isMobile: true }, platform: 'ios' })
  await page.evaluate((link) => Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { read: async () => [{ types: ['text/plain'], getType: async () => new Blob([link]) }], readText: async () => link } }), `${LINK}\n`)
  await page.locator('.dock-step').getByRole('button', { name: 'Open a link' }).tap()
  await page.getByRole('dialog').getByRole('button', { name: 'Paste' }).tap()
  await page.getByRole('heading', { name: 'Dock with hub.sam.example:47200?' }).waitFor()
  expect(await page.getByLabel('The link you were sent').inputValue()).toBe(LINK)
  await shot(page, '09-accept-ipad')
  await page.context().close()
}, 60_000)

test.skipIf(!ready)('accepting names the other hub before anything is opened, and says so of a link that is none', async () => {
  const page = await open(fake())
  await page.locator('.dock-step').getByRole('button', { name: 'Open a link' }).click()
  const field = page.getByLabel('The link you were sent')
  await field.fill('https://hub.sam.example/')
  await page.getByText('That is not a link to a docked chat.').waitFor()
  expect(await page.getByRole('button', { name: 'Dock', exact: true }).isDisabled()).toBe(true)
  await field.fill(LINK)
  await page.getByRole('heading', { name: 'Dock with hub.sam.example:47200?' }).waitFor()
  await shot(page, '09-accept')
  expect(await calls(page)).toEqual([])
  await refuse(page, 'hub-409')
  await page.getByRole('button', { name: 'Dock', exact: true }).click()
  await page.getByText('That link was used already or has run out.').waitFor()
  await page.context().close()
}, 60_000)

test.skipIf(!ready)('the seven emoji with their names; "different" goes to the app, and the warning stays', async () => {
  const code = { step: 'compare' as const, emoji: [0, 47, 22, 5, 61, 20, 36], decimals: [4821, 7310, 2956] }
  const page = await open(fake({ list: list([dock({ compared: false, state: 'waiting for the code', devices: [], compare: code })]) }))
  await row(page, 'New docked chat').click()
  await page.getByRole('heading', { name: 'Does the other device show the same?' }).waitFor()
  expect(await page.locator('.dock-code b').allInnerTexts()).toEqual(['Dog', 'Key', 'Fire', 'Pig', 'Headphones', 'Moon', 'Thumbs Up'])
  await shot(page, '10-code')
  await page.getByRole('button', { name: 'They’re different' }).click()
  await expect.poll(() => calls(page)).toEqual([['matched', { dock: 'dock-sam', yes: false }]])
  const waiting = dock({ compared: false, state: 'waiting for the code', devices: [] })
  await change(page, { list: list([waiting], { warnings: { 'dock-sam': { why: 'no-match', runs: 1, dead: false } } }) })
  await page.getByText('Someone may stand between you. 2 tries left.').waitFor()
  await shot(page, '11-differed')
  await change(page, { list: list([waiting], { warnings: { 'dock-sam': { why: 'stopped-there', runs: 2, dead: false } } }) })
  await page.getByText('One try left.').waitFor()
  expect(await page.getByText('Someone may stand between you').count()).toBe(0)
  await change(page, { list: list([dock({ compared: false, state: 'undocked', devices: [] })], { warnings: { 'dock-sam': { why: 'no-match', runs: 3, dead: true } } }) })
  await page.getByText('This link has ended').waitFor()
  await shot(page, '12-dead')
  await page.context().close()
}, 60_000)

test.skipIf(!ready)('who can read stands before the first word, and again when a device of another kind comes', async () => {
  const page = await open(fake({ list: list([dock()]), said: { 'dock-sam': words([]) } }))
  await row(page, 'Travel laptop').click()
  await page.getByText('They can read this on Travel laptop (Mac)').waitFor()
  expect(await page.locator('.dock-page textarea').count()).toBe(0)
  expect(await page.getByText('On Windows and Linux', { exact: false }).count()).toBe(0)
  await page.getByLabel('Their name, for you').fill('Sam')
  await shot(page, '13-told')
  await told(page)
  await page.getByPlaceholder('Message Sam').waitFor()
  expect(await calls(page)).toEqual([['rename', { dock: 'dock-sam', label: 'Sam' }]])
  // Another Mac says nothing new; a Windows PC does.
  await change(page, { list: list([dock({ label: 'Sam', devices: [mac, samsMac, samsPc] })]) })
  await page.getByText('programs running as them, agents included', { exact: false }).waitFor()
  expect(await page.locator('.dock-page textarea').count()).toBe(0)
  await shot(page, '14-told-windows')
  await told(page)
  await page.getByPlaceholder('Message Sam').waitFor()
  await page.context().close()
}, 60_000)

test.skipIf(!ready)('the chat: written, not delivered yet, refused; no request, no address, no storage knows a word of it', async () => {
  const page = await open(fake({ list: list([dock({ label: 'Sam', undelivered: [] })]), said: { 'dock-sam': SAID } }))
  await row(page, 'Sam').click()
  await told(page)
  const asked: string[] = []
  page.on('request', (r) => { if (!/\/client\/(docks\/asks|events|telemetry|state)/.test(r.url())) asked.push(r.url()) })
  const box = page.getByPlaceholder('Message Sam')
  await box.fill('Marker-Zebra see https://example.com/b.png <img src=https://example.com/c.png> \u{1F600} :party:')
  await box.press('Enter')
  await page.getByText('Not delivered yet').waitFor()
  expect(await box.inputValue()).toBe('')
  await page.waitForTimeout(700)
  await shot(page, '15-chat')
  expect(asked).toEqual([])
  expect(await page.locator('.dock-messages img').count()).toBe(0)
  const kept = await page.evaluate(async () => {
    const all = [location.href, document.title, ...Object.entries(localStorage).flat(), ...Object.entries(sessionStorage).flat()]
    for (const { name } of await indexedDB.databases()) {
      const db = await new Promise<IDBDatabase>((ok, no) => { const r = indexedDB.open(name!); r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error) })
      for (const s of db.objectStoreNames) all.push(JSON.stringify(await new Promise((ok) => { const r = db.transaction(s).objectStore(s).getAll(); r.onsuccess = () => ok(r.result) })))
      db.close()
    }
    return all.join('\n')
  })
  expect(kept).not.toMatch(/Marker-Zebra|keys arrive|Sam|Travel laptop/)
  // Refused by the app: the words are in the box again.
  await refuse(page, 'bad-text')
  await box.fill('Once more')
  await box.press('Enter')
  await page.getByText('That is too long for one message', { exact: true }).waitFor()
  expect(await box.inputValue()).toBe('Once more')
  await page.context().close()
}, 60_000)

test.skipIf(!ready)('what he began to write stands there when he comes back from another chat, and the app has both', async () => {
  const kim = dock({ id: 'dock-kim', label: 'Kim' })
  const page = await open(fake({ list: list([dock({ label: 'Sam' }), kim]), said: { 'dock-sam': SAID } }))
  await row(page, 'Sam').click()
  await told(page)
  await page.getByPlaceholder('Message Sam').fill('Half a thought')
  await row(page, 'Kim').click()
  await told(page)
  await page.getByPlaceholder('Message Kim').fill('Another')
  await expect.poll(() => calls(page)).toEqual([['draft', { dock: 'dock-sam', text: 'Half a thought' }], ['draft', { dock: 'dock-kim', text: 'Another' }]])
  await row(page, 'Sam').click()
  expect(await page.getByPlaceholder('Message Sam').inputValue()).toBe('Half a thought')
  await page.context().close()
}, 60_000)

test.skipIf(!ready)('words sent just before he left the chat, and refused, wait there as his draft', async () => {
  const page = await open(fake({ list: list([dock({ label: 'Sam' }), dock({ id: 'dock-kim', label: 'Kim' })]), said: { 'dock-sam': SAID } }))
  await row(page, 'Sam').click()
  await told(page)
  // The app takes its time over the message.
  await page.evaluate(() => {
    const w = globalThis as unknown as { __TAURI_INTERNALS__: { invoke: (cmd: string, args?: { what?: string }) => Promise<unknown> }; answer?: () => void }
    const { invoke } = w.__TAURI_INTERNALS__
    w.__TAURI_INTERNALS__.invoke = async (cmd, args) => {
      if (args?.what === 'send') { await new Promise<void>((go) => { w.answer = go }); throw { code: 'bad-text' } }
      return invoke(cmd, args)
    }
  })
  await page.getByPlaceholder('Message Sam').fill('A long story')
  await page.getByPlaceholder('Message Sam').press('Enter')
  await row(page, 'Kim').click()
  await page.evaluate(() => (globalThis as unknown as { answer: () => void }).answer())
  await expect.poll(async () => (await calls(page)).at(-1)).toEqual(['draft', { dock: 'dock-sam', text: 'A long story' }])
  await row(page, 'Sam').click()
  expect(await page.getByPlaceholder('Message Sam').inputValue()).toBe('A long story')
  await page.context().close()
}, 60_000)

test.skipIf(!ready)('older messages come in above what he reads, on his way up and at the very top too; at its end it shows the newest', async () => {
  const many = Array.from({ length: 260 }, (_, i) => ({ id: `n${i}`, device: samsMac.id, mine: false, text: `Note ${i}`, at: at - (260 - i) * 60_000, copiedFrom: null }))
  const page = await open(fake({ list: list([dock({ label: 'Sam' })]), said: { 'dock-sam': words(many) } }), { shape: PHONE, platform: 'ios', at: '#/dms' })
  await row(page, 'Sam').click()
  await page.locator('.dock-messages .message', { hasText: 'Note 259' }).waitFor()
  await page.waitForTimeout(500)
  const goes = await page.locator('.dock-messages').evaluate(async (el) => {
    const frame = () => new Promise(requestAnimationFrame), wait = (ms: number) => new Promise((done) => setTimeout(done, ms))
    const rows = () => [...el.querySelectorAll<HTMLElement>('.message')], top = (row: Element) => row.getBoundingClientRect().top
    const seen = () => rows().find((row) => top(row) > el.getBoundingClientRect().top)!
    const out: Array<{ rows: number; jumped: number }> = []
    const ended = el.scrollHeight - el.scrollTop - el.clientHeight
    // On his way up, and it goes on for a while after they came.
    const had = rows().length
    let jumped = 0
    for (let went = 0; went < 12;) {
      const row = seen(), was = top(row)
      if (rows().length > had) went++
      if (el.scrollTop < 60) break
      el.scrollTop -= 30
      await frame()
      await frame()
      jumped = Math.max(jumped, Math.abs(top(row) - was - 30))
    }
    const row = seen(), stood = top(row)
    await wait(700)
    out.push({ rows: rows().length - had, jumped: Math.max(jumped, Math.abs(top(row) - stood)) })
    // At the very top of what is there.
    const now = rows().length, first = rows()[0]!
    el.scrollTop = 0
    // By its foot: with older ones of the same person above it, it needs no name of its own.
    const foot = () => first.getBoundingClientRect().bottom, at = foot()
    for (let i = 0; i < 100 && rows().length === now; i++) await wait(20)
    await wait(300)
    out.push({ rows: rows().length - now, jumped: Math.abs(foot() - at) })
    return { ended, out }
  })
  expect(Math.abs(goes.ended)).toBeLessThanOrEqual(1)
  for (const { rows, jumped } of goes.out) { expect(rows).toBeGreaterThan(20); expect(jumped, JSON.stringify(goes)).toBeLessThanOrEqual(1) }
  await page.locator('.dock-messages').evaluate((el) => { el.scrollTop = el.scrollHeight })
  await page.waitForTimeout(500)
  await change(page, { said: { 'dock-sam': words([...many, { ...many[0]!, id: 'new', text: 'The newest', at: at + 1000 }]) } })
  await page.locator('.dock-messages .message', { hasText: 'The newest' }).waitFor()
  expect(await page.locator('.dock-messages').evaluate((el) => Math.round(el.scrollHeight - el.scrollTop - el.clientHeight))).toBeLessThanOrEqual(1)
  await page.context().close()
}, 60_000)

test.skipIf(!ready)('a message deleted on this device is gone at once, also one above the newest page', async () => {
  const page = await open(fake({ list: list([dock({ label: 'Sam' })]), said: { 'dock-sam': SAID } }))
  await row(page, 'Sam').click()
  const first = page.locator('.dock-messages .message', { hasText: 'Did the keys arrive?' })
  await first.waitFor()
  await change(page, { said: { 'dock-sam': { ...SAID, messages: SAID.messages.slice(1) } } })
  await page.waitForTimeout(200)
  await first.click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Delete on this device' }).or(page.getByRole('button', { name: 'Delete on this device' })).first().click()
  await first.waitFor({ state: 'detached' })
  // The app is told once Undo is gone.
  await expect.poll(async () => (await calls(page)).at(-1), { timeout: 20_000 }).toEqual(['delete', { dock: 'dock-sam', message: 'm1' }])
  await page.context().close()
}, 60_000)

test.skipIf(!ready)('a link asks first and names the site in plain letters', async () => {
  const page = await open(fake({ list: list([dock({ label: 'Sam' })]), said: { 'dock-sam': words([{ ...SAID.messages[0]!, text: 'javascript:alert(1) and https://ex\u0430mple.com/x.' }]) } }))
  await row(page, 'Sam').click()
  expect(await page.locator('.dock-link').allInnerTexts()).toEqual(['https://ex\u0430mple.com/x'])
  await page.locator('.dock-link').click()
  await page.getByRole('heading', { name: 'Open xn--exmple-4nf.com?' }).waitFor()
  await shot(page, '16-open-link')
  const opened = () => page.evaluate(() => (window as unknown as { opened: unknown[] }).opened)
  await page.evaluate(KEEP_OUTSIDE)
  await page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click()
  expect(await opened()).toEqual([])
  await page.locator('.dock-link').click()
  expect(await opened()).toEqual([])
  await page.getByRole('dialog').getByRole('button', { name: 'Open' }).click()
  expect(await opened()).toEqual(['https://xn--exmple-4nf.com/x'])
  await page.context().close()
}, 60_000)

test.skipIf(!ready)('out of step, stopped, undocked: nothing can be written, and the one way on stands there', async () => {
  const page = await open(fake({ list: list([dock({ label: 'Sam', fault: { by: samsMac.id, code: 'out-of-step', repair: true } })]), said: { 'dock-sam': SAID } }))
  await row(page, 'Sam').click()
  await page.getByText('Travel laptop is out of step.', { exact: false }).waitFor()
  expect(await page.locator('.dock-page textarea').count()).toBe(0)
  await shot(page, '17-out-of-step')
  await page.getByRole('button', { name: 'Make it anew' }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: 'Make anew' }).click()
  await expect.poll(() => calls(page)).toEqual([['repair', { dock: 'dock-sam', without: [] }]])
  // One message that cannot be read is no reason to make anything anew.
  await change(page, { list: list([dock({ label: 'Sam', fault: { by: samsMac.id, code: 'newer-version', repair: false } })]) })
  await page.getByRole('button', { name: 'Start writing' }).waitFor()
  await change(page, { list: list([dock({ label: 'Sam', state: 'undocked', devices: [], undelivered: ['m2'] })]) })
  await page.getByText('Not delivered', { exact: true }).waitFor()
  await page.getByRole('button', { name: 'Delete chat' }).waitFor()
  await shot(page, '18-undocked')
  await page.context().close()
}, 60_000)

test.skipIf(!ready)('after an undock nobody is named who may not have done it, and a copy says where it came from only while that is known', async () => {
  const gone = dock({ label: 'Sam', state: 'undocked', devices: [], copied: { from: 'their-desk', at } })
  const said = words([{ ...SAID.messages[0]!, copiedFrom: 'their-desk' }], [{ line: 'undocked', at: at + 1000, device: null, name: null, mine: false, by: null }])
  const own = { compare: null, job: null, large: [], absent: [], devices: [{ device: 'hub-desk', name: 'Desktop', kind: 'windows', signedIn: at, in: true, me: false, dockId: 'their-desk' }] }
  const page = await open(fake({ list: list([gone], { own }), said: { 'dock-sam': said } }))
  await row(page, 'Sam').click()
  await page.getByText('This chat was undocked').waitFor()
  await page.getByText(/^Copied from Desktop, /).waitFor()
  await change(page, { list: list([gone]) })
  await page.getByText(/^Copied (?!from)/).waitFor()
  expect(await page.locator('.dock-page').innerText()).not.toMatch(/Sam undocked|A new device/)
  await page.context().close()
}, 60_000)

test.skipIf(!ready)('a device taken out can delete the chat, but one that stopped for all is undocked from there too', async () => {
  const page = await open(fake({ list: list([dock({ label: 'Sam', stopped: true, removed: 'gone' })]), said: { 'dock-sam': SAID } }))
  await row(page, 'Sam').click()
  const foot = page.locator('.dock-foot')
  await foot.getByRole('button', { name: 'Undock' }).waitFor()
  await row(page, 'Sam').getByText('Needs you').waitFor()
  expect(await page.getByRole('button', { name: 'Delete chat' }).count()).toBe(0)
  await page.getByRole('button', { name: 'More', exact: true }).click()
  await page.getByText('Name and devices').waitFor()
  expect(await page.getByText('Make the chat anew').count()).toBe(0)
  await page.keyboard.press('Escape')
  // Taken out, and no more than that: nothing is offered that this device cannot do.
  await change(page, { list: list([dock({ label: 'Sam', removed: 'gone' })]) })
  await page.getByText('This device was taken out of the chat.').waitFor()
  await row(page, 'Sam').getByText('Removed').waitFor()
  expect(await page.getByRole('button', { name: 'More', exact: true }).count()).toBe(0)
  await foot.getByRole('button', { name: 'Delete chat' }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: 'Delete', exact: true }).click()
  await expect.poll(() => calls(page)).toEqual([['forget', { dock: 'dock-sam' }]])
  await page.context().close()
}, 60_000)

test.skipIf(!ready)('his devices: one to approve, the press that also gives the chats, one to remove', async () => {
  const own = { compare: null, job: null, large: [], absent: [], devices: [{ device: 'hub-desk', name: 'Desktop', kind: 'windows', signedIn: at, in: false, me: false, dockId: 'their-desk' }] }
  const group = dock({ id: 'self-1', own: true, devices: [mac, { ...mac, id: 'mine-pad', me: false, name: 'iPad', kind: 'ipad' }] })
  const page = await open(fake({ list: list([group], { own }) }))
  await page.getByRole('button', { name: 'Docked chats menu' }).click()
  await page.getByRole('menuitem', { name: 'Your devices' }).click()
  await page.getByText('Not in them').waitFor()
  await shot(page, '19-devices')
  await page.getByRole('button', { name: 'Approve' }).click()
  await expect.poll(() => calls(page)).toEqual([['approve', { device: 'hub-desk' }]])
  await change(page, { list: list([group], { own: { ...own, job: { action: 'add', devices: ['their-desk'], left: ['self-1'], waits: true, why: null } } }) })
  await page.getByText('Add Desktop to your docked chats?').waitFor()
  await page.getByText('It gets everything written there so far.').waitFor()
  await shot(page, '20-add')
  await page.getByRole('button', { name: 'Confirm' }).click()
  await expect.poll(async () => (await calls(page)).at(-1)).toEqual(['goOn', {}])
  // Docked after the iPad came: one press brings it in, without a code.
  await change(page, { list: list([group, dock({ label: 'Sam' })], { own: { ...own, absent: [{ device: 'mine-pad', docks: ['dock-sam'] }] } }) })
  await page.getByText('iPad is missing a chat').waitFor()
  await shot(page, '24-absent')
  await page.getByRole('button', { name: 'Add', exact: true }).click()
  await expect.poll(async () => (await calls(page)).at(-1)).toEqual(['bring', { device: 'mine-pad' }])
  await page.context().close()
}, 60_000)

test.skipIf(!ready)('a device without docked chats says what to do there and is not approved; a code between his devices can be left', async () => {
  const device = { device: 'hub-pad', name: 'iPad', kind: 'ipad', signedIn: at, in: false, me: false, dockId: null as string | null }
  const own = { compare: null, job: null, large: [], absent: [], devices: [device] }
  const group = dock({ id: 'self-1', own: true, devices: [mac] })
  const page = await open(fake({ list: list([group], { own }) }))
  await page.getByRole('button', { name: 'Docked chats menu' }).click()
  await page.getByRole('menuitem', { name: 'Your devices' }).click()
  await page.getByText('iPad · set up docked chats on it first').waitFor()
  expect(await page.getByRole('button', { name: 'Approve' }).count()).toBe(0)
  await shot(page, '25-not-set-up')
  // Set up there: now it can be approved. The app may still know better.
  const there = { ...own, devices: [{ ...device, dockId: 'my-pad' }] }
  await change(page, { list: list([group], { own: there }) })
  await refuse(page, 'not-set-up')
  await page.getByRole('button', { name: 'Approve' }).click()
  await page.getByText('Set up docked chats on that device first.').waitFor()
  expect(await page.getByText('set up docked chats on it first').count()).toBe(0)
  await refuse(page, undefined)
  for (const [step, title] of [['begins', 'Open docked chats on the other device'], ['waits', 'Now press “They match” there, too']] as const) {
    await page.getByRole('button', { name: 'Approve' }).click()
    await expect.poll(async () => (await calls(page)).at(-1)).toEqual(['approve', { device: 'hub-pad' }])
    await change(page, { list: list([group], { own: { ...there, compare: { device: 'my-pad', starts: true, step } } }) })
    await page.getByText(title).waitFor()
    if (step === 'begins') await shot(page, '26-own-begins')
    await page.getByRole('button', { name: 'Cancel' }).click()
    await expect.poll(async () => (await calls(page)).at(-1)).toEqual(['ownStop', {}])
    await change(page, { list: list([group], { own: there }) })
    await page.getByRole('button', { name: 'Approve' }).waitFor()
  }
  expect((await calls(page)).filter(([what]) => what === 'ownStop')).toHaveLength(2)
  await page.context().close()
}, 60_000)

test.skipIf(!ready)('a phone: the list with who wrote last, and the chat', async () => {
  const page = await open(fake({ list: list([dock({ label: 'Sam', unread: 2, last: { text: 'Good. This is the place', at: at + 120_000, mine: false } })]), said: { 'dock-sam': SAID } }), { shape: PHONE, platform: 'ios', at: '#/dms' })
  await row(page, 'Sam').waitFor()
  await shot(page, '21-phone-list')
  await row(page, 'Sam').tap()
  await page.getByText('Did the keys arrive?').waitFor()
  await expect.poll(() => calls(page)).toContainEqual(['read', { dock: 'dock-sam' }])
  await shot(page, '22-phone-told')
  await told(page)
  await shot(page, '22-phone-chat')
  await page.context().close()
}, 60_000)

const ASKER = { id: 'desk', name: 'Linux desk', kind: 'linux', signed_in: Date.now() - 86_400_000 * 9 }
const REMOVE = { id: 'ask-1', from: ASKER, seconds: 90, page: { act: 'remove', docks: [{ own: true }, { hub: 'hub.sam.example:47200' }], devices: [{ id: 'old', name: 'Old laptop', kind: 'windows', signed_in: Date.now() - 86_400_000 * 90, in_dock: true }], unknown: 1 } }
const ANSWERS = { shape: PHONE, platform: 'ios', at: '#/dms', features: ['step-up', 'dock-answer'] }

test.skipIf(!ready)('the phone confirms for a computer: which one, what, for which chats, and the number typed once', async () => {
  const page = await open(fake(), { ...ANSWERS, asks: [REMOVE] })
  const sheet = page.getByRole('dialog', { name: 'Linux desk asks you to confirm' })
  await sheet.waitFor()
  await sheet.getByText('Remove Old laptop from your docked chats').waitFor()
  await sheet.getByText('In: your own devices, the chat with hub.sam.example:47200.').waitFor()
  await sheet.getByText('One device named here is not known to this hub.').waitFor()
  expect(await sheet.getByRole('button', { name: 'Confirm' }).isDisabled()).toBe(true)
  await sheet.getByLabel('The number on Linux desk').fill('4x7')
  await shot(page, '23-confirm')
  await sheet.getByRole('button', { name: 'Confirm' }).click()
  await expect.poll(() => calls(page)).toEqual([['dock_answer', { id: 'ask-1', digits: '47' }]])
  await expect.poll(() => sheet.count()).toBe(0)
  await page.context().close()
}, 60_000)

test.skipIf(!ready).each([['phone', { ...ANSWERS }], ['computer', { ...ANSWERS, shape: DESK, platform: 'macos' }]] as const)('on a %s: a confirm that is only closed is no answer, and one press brings it back', async (_, as) => {
  const asks: unknown[] = [REMOVE], page = await open(fake(), { ...as, asks }), said: string[] = []
  page.on('request', (r) => { if (r.url().includes('/client/docks/asks/')) said.push(r.method()) })
  await page.route('**/client/docks/asks/*', (r) => r.fulfill({ json: {} }))
  const sheet = page.getByRole('dialog', { name: 'Linux desk asks you to confirm' })
  await sheet.waitFor()
  await page.keyboard.press('Escape')
  await sheet.waitFor({ state: 'detached' })
  await page.getByText('Not answered yet').waitFor()
  await shot(page, `24-closed-${_}`)
  // The hub names it again with the next news: it is not put before him a second time by that.
  const heard = page.waitForResponse('**/client/docks/asks')
  t.hub.events.send('DOCK_ASK', {}, { hubOwner: true })
  await heard
  await page.waitForTimeout(200)
  expect(await sheet.count()).toBe(0)
  expect(said).toEqual([])
  await page.getByRole('button', { name: 'Answer', exact: true }).click()
  await sheet.getByLabel('The number on Linux desk').waitFor()
  await page.keyboard.press('Escape')
  await sheet.waitFor({ state: 'detached' })
  asks.length = 0
  await page.getByRole('button', { name: 'Answer', exact: true }).click()
  await page.getByText('This request is over').waitFor()
  expect(said).toEqual([])
  // His No is one still.
  asks.push({ ...REMOVE, id: 'ask-9' })
  t.hub.events.send('DOCK_ASK', {}, { hubOwner: true })
  await sheet.getByRole('button', { name: 'That wasn’t me' }).click()
  await expect.poll(() => said).toEqual(['DELETE'])
  await page.context().close()
}, 60_000)

test.skipIf(!ready).each([['phone', PHONE], ['computer', DESK]] as const)('on a %s: a message deleted here goes when Undo does, and not before', async (name, shape) => {
  const page = await open(fake({ list: list([dock({ label: 'Sam', last: { text: SAID.messages[2]!.text, at: SAID.messages[2]!.at, mine: false } })]), said: { 'dock-sam': structuredClone(SAID) } }), { shape, ...(name === 'phone' ? { platform: 'ios', at: '#/dms' } : {}) })
  const gone = async () => (await calls(page)).filter(([what]) => what === 'delete').map(([, w]) => (w as { message: string }).message)
  const drop = async (words: string) => {
    const it = page.locator('.dock-messages .message', { hasText: words })
    if (name === 'phone') await it.dispatchEvent('contextmenu', { bubbles: true, clientX: 200, clientY: 300 }); else await it.click({ button: 'right' })
    await page.getByText(/^Delete on This Device$/i).click()
    await it.waitFor({ state: 'detached' })
    await page.getByText('Message deleted').waitFor()
    return it
  }
  const undo = page.getByRole('button', { name: 'Undo', exact: true })
  await row(page, 'Sam').click()
  if (await page.getByRole('button', { name: 'Start writing' }).count()) await told(page)
  const last = await drop('This is the place')
  await shot(page, `25-deleted-${name}`)
  await undo.click()
  await last.waitFor()
  await page.waitForTimeout(300)
  expect(await gone()).toEqual([])
  // Two, one after the other: the first goes as the second takes its place.
  await drop('This is the place')
  await drop('the spare one'.replace('the', 'The'))
  await expect.poll(gone).toEqual(['m3'])
  // Locked meanwhile, it goes as they open again.
  await news(page, { kind: 'shut' })
  await change(page, { open: false })
  await undo.waitFor({ state: 'detached', timeout: 15_000 })
  expect(await gone()).toEqual(['m3'])
  await change(page, { open: true })
  await page.getByRole('button', { name: 'Unlock' }).click()
  await page.getByText('Did the keys arrive?').waitFor()
  await expect.poll(gone).toEqual(['m3', 'm2'])
  expect(await page.getByText('The spare one').count()).toBe(0)
  // Lock now takes it along first, also from an app that is slow to answer.
  await change(page, { said: { 'dock-sam': structuredClone(SAID) } })
  await page.locator('.dock-messages .message', { hasText: 'This is the place' }).waitFor()
  await drop('This is the place')
  await page.evaluate(() => { (globalThis as unknown as { dockSlow: number }).dockSlow = 200 })
  if (name === 'phone') await page.getByRole('button', { name: 'Channels', exact: true }).last().click()
  await page.getByRole('button', { name: 'Docked chats menu' }).click()
  await page.getByText(/^Lock now$/i).click()
  await expect.poll(async () => (await page.evaluate(() => (globalThis as unknown as { dockFake: Fake }).dockFake.open))).toBe(false)
  expect(await gone()).toEqual(['m3', 'm2', 'm3'])
  expect(await page.evaluate(() => (globalThis as unknown as { dockFake: Fake }).dockFake.said['dock-sam']!.messages.map((m) => m.id))).toEqual(['m1', 'm2'])
  await page.evaluate(() => { (globalThis as unknown as { dockSlow: number }).dockSlow = 0 })
  await change(page, { open: true })
  if (name === 'phone') await row(page, 'Locked').click()
  await page.getByRole('button', { name: 'Unlock' }).click()
  await page.getByText('Did the keys arrive?').waitFor()
  // An app that is put away does not wait for the end of it.
  await drop('Did the keys arrive?')
  await page.evaluate(() => { Object.defineProperty(document, 'hidden', { configurable: true, get: () => true }); document.dispatchEvent(new Event('visibilitychange')) })
  await expect.poll(gone).toEqual(['m3', 'm2', 'm3', 'm1'])
  await page.context().close()
}, 90_000)

test.skipIf(!ready)('a wrong number stays to be read when the hub has ended the request; one that ran out or was taken back goes', async () => {
  const asks: unknown[] = [REMOVE]
  const page = await open(fake(), { ...ANSWERS, asks })
  const sheet = page.getByRole('dialog', { name: 'Linux desk asks you to confirm' })
  await refuse(page, 'hub-403')
  await sheet.getByLabel('The number on Linux desk').fill('11')
  asks.length = 0
  await sheet.getByRole('button', { name: 'Confirm' }).click()
  const wrong = sheet.getByText('That is not the number on Linux desk. Start there again.')
  await wrong.waitFor()
  const look = async () => {
    const answered = page.waitForResponse('**/client/docks/asks')
    t.hub.events.send('DOCK_ASK', {}, { hubOwner: true })
    await answered
    await page.waitForTimeout(100)
  }
  await look()
  expect(await wrong.isVisible()).toBe(true)
  await sheet.getByRole('button', { name: 'Close' }).last().click()
  await expect.poll(() => sheet.count()).toBe(0)
  // Asked while the app is open, then taken back on the computer.
  asks.push({ ...REMOVE, id: 'ask-2' })
  await look()
  await sheet.waitFor()
  asks.length = 0
  await look()
  await expect.poll(() => sheet.count()).toBe(0)
  asks.push({ ...REMOVE, id: 'ask-3', seconds: 1 })
  await look()
  asks.length = 0
  await expect.poll(() => sheet.count()).toBe(0)
  await page.context().close()
}, 60_000)

test.skipIf(!ready)('a confirm that did not go says why where only the app knows; asked again, one that counted is over, not failed', async () => {
  const page = await open(fake(), { ...ANSWERS, asks: [REMOVE] })
  const sheet = page.getByRole('dialog', { name: 'Linux desk asks you to confirm' })
  const press = () => sheet.getByRole('button', { name: 'Confirm' }).click()
  await refuse(page, 'not-confirmed')
  await sheet.getByLabel('The number on Linux desk').fill('47')
  await press()
  await sheet.getByText('the words of the app').waitFor()
  await refuse(page, 'hub-away')
  await press()
  await sheet.getByText('Your hub can’t be reached. Try again.').waitFor()
  expect(await sheet.getByText('the words of the app').count()).toBe(0)
  await refuse(page, 'hub-404')
  await press()
  await sheet.getByText('This request is over.').waitFor()
  expect(await sheet.getByRole('button', { name: 'Confirm' }).count()).toBe(0)
  await page.context().close()
}, 60_000)

test.skipIf(!ready)('an app that cannot answer for others shows no request', async () => {
  const page = await open(fake(), { ...ANSWERS, features: ['step-up'], asks: [REMOVE] })
  await page.locator('.rail-item').first().waitFor()
  await page.waitForTimeout(500)
  expect(await page.getByRole('dialog').count()).toBe(0)
  await page.context().close()
}, 60_000)
