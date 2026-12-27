// What leaves Vocorum opens on every device. The web view of the iPhone and iPad app makes no window for window.open
// and none for the app's own address (iosApp in fold-kit.ts), so each of these did nothing there, without a word.
import fs from 'node:fs'
import path from 'node:path'
import { AttachmentBuilder } from 'discord.js'
import type { Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { openOutside } from '../web/src/outside.ts'
import { behaviour, engine, IOS_APP_FEATURES, startFold, type Fold } from './fold-kit.ts'
import { KEEP_OUTSIDE } from './helpers.ts'

let f: Fold, link: string, files: string
const SITE = 'https://outside.invalid/page'
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')
beforeAll(async () => {
  if (!behaviour) return
  f = await startFold()
  link = (await f.demo.thread.send(`The page is at ${SITE}`)).id
  files = (await f.demo.thread.send({ content: 'Files', files: [new AttachmentBuilder(PNG, { name: 'dawn.png' }), new AttachmentBuilder(Buffer.from('zip bytes'), { name: 'a build.zip' }), new AttachmentBuilder(Buffer.from('one\ntwo'), { name: 'notes.txt' })] })).id
}, 120_000)
afterAll(async () => { if (f) await f.stop() })

const app = async (device: 'phone' | 'tablet') => {
  const p = await f.page(device === 'phone' ? 'phone' : { width: 1180, height: 820 }, {}, { ios: true, touch: true })
  await p.route('**/app/info', (r) => r.fulfill({ json: { version: '0.2.70', platform: 'ios', paired: true, signedOut: false, origin: 'https://hub.invalid', device, pendingLink: null, features: IOS_APP_FEATURES } }))
  await p.addInitScript(() => {
    const w = window as unknown as { shared: string[] }
    w.shared = []
    navigator.share = async (d) => { w.shared.push(...(d?.files ?? []).map((x) => x.name)) }
    navigator.canShare = () => true
  })
  await f.go(p, `#/c/${f.demo.thread.id}`)
  await p.locator(`#m-${files}`).waitFor()
  return p
}
// The app hands what would leave its page to Safari, and the page stays. Seen as the page's own navigation in the engine
// the app has; Chromium drops one that a closing menu's Back overtakes, so there it is the address that was pressed.
const leaves = async (p: Page, act: () => Promise<unknown>) => {
  const went: string[] = [], here = p.url()
  if (engine !== 'webkit') {
    await p.evaluate(KEEP_OUTSIDE)
    await act()
    await expect.poll(() => p.evaluate(() => (window as unknown as { opened: string[] }).opened)).toHaveLength(1)
    return p.evaluate(() => (window as unknown as { opened: string[] }).opened[0]!)
  }
  await p.route((u) => u.origin !== f.origin, (r) => { if (r.request().isNavigationRequest()) went.push(r.request().url()); return r.abort() })
  await act()
  await expect.poll(() => went).toHaveLength(1)
  expect(p.url()).toBe(here)
  return went[0]!
}

for (const device of ['phone', 'tablet'] as const) {
  test.skipIf(!behaviour)(`${device} app: Open Link on a held link opens it`, async () => {
    const p = await app(device)
    try {
      await p.locator(`#m-${link} .markdown a`).click({ button: 'right' })
      expect(await leaves(p, () => p.locator('.sheet .sheet-item', { hasText: /^Open Link$/ }).click())).toBe(SITE)
    } finally { await p.context().close() }
  }, 60_000)

  test.skipIf(!behaviour)(`${device} app: Open Media Link on a picture opens the file`, async () => {
    const p = await app(device)
    try {
      await p.locator(`#m-${files} .media-cell img`).first().click({ button: 'right' })
      expect(await leaves(p, () => p.locator('.sheet .sheet-item', { hasText: /^Open Media Link$/ }).click())).toMatch(/^https:\/\/hub\.invalid\/attachments\/\d+\/dawn\.png/)
    } finally { await p.context().close() }
  }, 60_000)

  test.skipIf(!behaviour)(`${device} app: the name of a file nothing here can show gives the file, as Download does`, async () => {
    const p = await app(device)
    try {
      await p.locator(`#m-${files} a.file-link`, { hasText: 'a build.zip' }).click()
      await expect.poll(() => p.evaluate(() => (window as unknown as { shared: string[] }).shared)).toEqual(['a build.zip'])
    } finally { await p.context().close() }
  }, 60_000)
}

test.skipIf(!behaviour)('a browser: View whole file shows the text in its own tab, a page as its letters', async () => {
  const p = await f.page('desktop')
  try {
    await f.go(p, `#/c/${f.demo.thread.id}`)
    // Sent from the app: a bot of the test gives a file no type of its own, and such a file downloads.
    await p.evaluate(async (chat) => {
      const upload = await (await fetch('/client/uploads', { method: 'POST', headers: { 'content-type': 'text/html', 'x-filename': 'page.html' }, body: '<!doctype html>\n<b>letters</b>\n' })).json()
      await fetch(`/client/channels/${chat}/messages`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ content: 'whole', attachmentIds: [upload.id] }) })
    }, f.demo.thread.id)
    const [tab] = await Promise.all([p.waitForEvent('popup'), p.locator('.message', { hasText: 'page.html' }).getByRole('link', { name: 'View whole file' }).click()])
    await tab.waitForLoadState()
    expect(await tab.locator('body').innerText()).toContain('<b>letters</b>')
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('the desktop app: View whole file goes to the browser, by the address of the hub, and not into Downloads', async () => {
  const p = await f.page('desktop', {}, { windows: true })
  try {
    await p.context().route('**/app/info', (r) => r.fulfill({ json: { version: '0.2.70', platform: 'windows', paired: true, signedOut: false, origin: 'https://hub.invalid', device: 'desktop', pendingLink: null, features: [] } }))
    await f.go(p, `#/c/${f.demo.thread.id}`)
    expect(await p.locator(`#m-${files}`).getByRole('link', { name: 'View whole file' }).getAttribute('href')).toMatch(/^https:\/\/hub\.invalid\/attachments\/\d+\/notes\.txt\?.*inline=1$/)
    await p.locator(`#m-${files} .media-open`).first().click()
    expect(await p.getByRole('link', { name: 'Open in browser' }).getAttribute('href')).toMatch(/^https:\/\/hub\.invalid\/attachments\/\d+\/dawn\.png/)
    // Pressed, each asks for a window there, which the app hands to the browser. What the app saves is asked for at its own address.
    await p.context().route('https://hub.invalid/**', (r) => r.fulfill({ body: '' }))
    const opens = async (name: string) => { const [there] = await Promise.all([p.waitForEvent('popup'), p.getByRole('link', { name }).first().click()]); await there.waitForLoadState(); const url = there.url(); await there.close(); return url }
    expect(await opens('Open in Browser')).toMatch(/^https:\/\/hub\.invalid\/attachments\/\d+\/dawn\.png/)
    await p.keyboard.press('Escape')
    await p.locator('.lightbox').waitFor({ state: 'detached' })
    expect(await opens('View whole file')).toMatch(/^https:\/\/hub\.invalid\/attachments\/\d+\/notes\.txt/)
    expect(await p.locator('.copy-notice').count()).toBe(0)
  } finally { await p.context().close() }
}, 60_000)

// A Mac's web view refuses a `download` link without a word: Download and Save Image saved nothing there. The app saves
// what is asked for in a new window, on every computer.
for (const way of ['the Download button', 'Save Image', 'a file\u2019s name'] as const) test.skipIf(!behaviour)(`a computer\u2019s app: ${way} gives the file to the app, and says so when it cannot`, async () => {
  const p = await f.page('desktop', {}, { windows: true })
  try {
    const downloads: string[] = []
    await p.addInitScript(() => {
      // What the app's shell is asked for: a click on a made link to a new window. Nothing opens here.
      const click = HTMLAnchorElement.prototype.click
      // Windows: a request made in the moment a new window opens fails.
      let opened = -1000
      HTMLAnchorElement.prototype.click = function () { if (this.target === '_blank') { opened = performance.now(); (window as unknown as { handed: string[] }).handed.push(this.pathname) } else click.call(this) }
      const get = window.fetch
      window.fetch = (...a) => performance.now() - opened < 50 ? Promise.reject(new TypeError('Failed to fetch')) : get(...a)
      ;(window as unknown as { handed: string[] }).handed = []
    })
    p.on('download', (d) => void downloads.push(d.suggestedFilename()))
    await f.go(p, `#/c/${f.demo.thread.id}`)
    const row = p.locator(`#m-${files}`), name = way === 'Save Image' ? 'dawn.png' : 'a%20build.zip'
    await row.waitFor()
    const act = async () => {
      if (way === 'the Download button') return row.getByRole('link', { name: 'Download a build.zip' }).click()
      if (way !== 'Save Image') return row.locator('a.file-link', { hasText: 'a build.zip' }).click()
      await row.locator('.media-cell img').first().click({ button: 'right' })
      await p.locator('.sheet .sheet-item', { hasText: /^Save Image$/ }).click()
    }
    await act()
    const asked = () => p.evaluate(() => (window as unknown as { handed: string[] }).handed)
    await expect.poll(asked).toEqual([expect.stringMatching(new RegExp(`^/attachments/\\d+/${name}$`))])
    await p.waitForTimeout(900)
    expect(await p.locator('.copy-notice[role=alert]').count()).toBe(0)
    await p.route('**/attachments/**', (r) => r.fulfill({ status: 410, body: '' }))
    await act()
    await p.getByText('The file was not saved. This file is unavailable.').waitFor()
    expect(await asked()).toHaveLength(2)
    expect(downloads).toEqual([])
  } finally { await p.context().close() }
}, 60_000)

test.skipIf(!behaviour)('a computer\u2019s app that says what became of a file: the page asks nothing of its own, and says where it is or why not', async () => {
  const p = await f.page('desktop', {}, { windows: true })
  try {
    await p.context().route('**/app/info', (r) => r.fulfill({ json: { version: '0.2.103', platform: 'windows', paired: true, signedOut: false, origin: 'https://hub.invalid', device: 'desktop', pendingLink: null, features: ['saves'] } }))
    await p.addInitScript(() => { const click = HTMLAnchorElement.prototype.click; HTMLAnchorElement.prototype.click = function () { if (this.target !== '_blank') click.call(this) } })
    await f.go(p, `#/c/${f.demo.thread.id}`)
    const asked: string[] = []
    p.on('request', (r) => { if (r.url().includes('build.zip')) asked.push(r.url()) })
    await p.locator(`#m-${files}`).getByRole('link', { name: 'Download a build.zip' }).click()
    const app = (detail: object) => p.evaluate((d) => { window.dispatchEvent(new CustomEvent('vocorum:save', { detail: d })) }, detail)
    const said = p.locator('.copy-notice')
    await app({ id: 1, state: 'saving', name: 'a build.zip' })
    await app({ id: 1, state: 'saved', name: 'a build (1).zip', folder: 'Downloads' })
    await expect.poll(() => said.innerText()).toBe('a build (1).zip is in Downloads')
    await p.waitForTimeout(1200)
    expect(await p.getByText('Saving a build.zip').count()).toBe(0)
    await app({ id: 2, state: 'saving', name: 'a film.mov' })
    await p.getByText('Saving a film.mov').waitFor()
    if (process.env['HUB_SCREENSHOTS']) await p.screenshot({ path: `${process.env['HUB_SCREENSHOTS']}/saving.png`, animations: 'disabled' })
    await app({ id: 2, state: 'failed', name: 'a film.mov', why: 'full' })
    await p.locator('.copy-notice[role=alert]').getByText('a film.mov was not saved. There is no room left on this computer.').waitFor()
    if (process.env['HUB_SCREENSHOTS']) await p.screenshot({ path: `${process.env['HUB_SCREENSHOTS']}/unsaved.png`, animations: 'disabled' })
    expect(asked).toEqual([])
  } finally { await p.context().close() }
}, 60_000)

test('only web and mail addresses leave', () => {
  const went: string[] = [], page = globalThis as unknown as { document?: unknown }
  page.document = { createElement: () => ({ href: '', click() { went.push(this.href) } }) }
  try {
    for (const no of ['javascript:alert(1)', 'data:text/html,x', 'blob:https://a.invalid/1', 'file:///etc/hosts', 'vocorum://pair', 'hub://localhost/', 'tel:1', '/client/state', '//a.invalid', '', ' javascript:alert(1)', 'java\nscript:alert(1)']) expect(openOutside(no), no).toBe(false)
    expect(went).toEqual([])
    for (const yes of ['https://a.invalid/x?y#z', 'http://a.invalid/', 'mailto:sam@a.invalid']) expect(openOutside(yes)).toBe(true)
    expect(went).toEqual(['https://a.invalid/x?y#z', 'http://a.invalid/', 'mailto:sam@a.invalid'])
  } finally { delete page.document }
})

test('nothing in the page opens a window another way', () => {
  const root = path.join(import.meta.dirname, '../web/src')
  const other = (fs.readdirSync(root, { recursive: true }) as string[]).filter((name) => /\.tsx?$/.test(name) && /\bwindow\.open\(/.test(fs.readFileSync(path.join(root, name), 'utf8')))
  expect(other).toEqual([])
})
