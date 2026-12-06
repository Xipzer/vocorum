// Bookmarks in the built PWA: the message menu saves one, the toolbar shows it filled, the Inbox
// lists it with a remove; a state load in flight never undoes a bookmark made meanwhile.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { chromium, type Browser, type Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { Hub } from '../src/hub.ts'
import { LOGIN, pairedDevice, startTestHub, type TestDevice, visit } from './helpers.ts'

const webDir = process.env['VOCORUM_REVIEW_WEB'] ?? path.resolve(import.meta.dirname, '../web/dist')
const cache = path.join(os.homedir(), '.cache/ms-playwright')
const chrome = process.env['PLAYWRIGHT_CHROMIUM'] ?? (fs.existsSync(cache) ? fs.readdirSync(cache).sort().reverse().map((d) => path.join(cache, d, 'chrome-linux64/chrome')).find((f) => fs.existsSync(f)) : undefined)
const check = test.skipIf(!chrome || !fs.existsSync(path.join(webDir, 'index.html')))

let t: Awaited<ReturnType<typeof startTestHub>>
let owner: TestDevice
let browser: Browser
let general: string

const post = async (content: string) => (await owner.json(`/client/channels/${general}/messages`, { method: 'POST', json: { content } })).id as string
const saved = async () => ((await owner.json('/client/bookmarks')).bookmarks as Array<{ message: { id: string } }>).map((b) => b.message.id)
const reload = () => t.hub.events.send('ACCESS_CHANGED', { guild_id: t.config.guildId }, { guildId: t.config.guildId })

async function open(before?: (p: Page) => Promise<unknown>): Promise<Page> {
  const c = await browser.newContext({ viewport: { width: 1584, height: 991 }, extraHTTPHeaders: { 'tailscale-user-login': LOGIN }, serviceWorkers: 'block', reducedMotion: 'reduce' })
  const k = owner.cookie!.indexOf('=')
  await c.addCookies([{ name: owner.cookie!.slice(0, k), value: owner.cookie!.slice(k + 1), url: owner.origin.replace('http:', 'https:') + '/', secure: true, httpOnly: true }])
  const p = await c.newPage()
  p.setDefaultTimeout(8000)
  await before?.(p)
  await visit(p, `${owner.origin}/#/c/${general}`)
  await p.getByPlaceholder('Message #general').waitFor()
  return p
}

const menu = async (p: Page, id: string) => {
  await p.locator(`#m-${id} .markdown`).first().click({ button: 'right' })
  await p.getByRole('menuitem', { name: 'Reply' }).waitFor()
}

beforeAll(async () => {
  if (!chrome || !fs.existsSync(path.join(webDir, 'index.html'))) return
  t = await startTestHub({ extensions: [] })
  await t.hub.stop()
  t.hub = new Hub({ paths: t.paths, config: t.config, port: 0, webDir, extensions: [] })
  await t.hub.start()
  owner = await pairedDevice(t.hub)
  general = (await owner.json('/client/state')).channels.find((c: { name: string }) => c.name === 'general').id
  browser = await chromium.launch({ executablePath: chrome })
}, 60_000)

afterAll(async () => {
  await browser?.close()
  await t?.cleanup()
})

check('the message menu bookmarks, the toolbar shows it filled, and the Inbox lists it with a remove', async () => {
  const id = await post('The release checklist lives here.')
  const p = await open()
  await menu(p, id)
  await p.getByRole('menuitem', { name: 'Bookmark Message', exact: true }).click()
  await expect.poll(saved).toEqual([id])
  await p.locator(`#m-${id}`).hover()
  await p.locator(`#m-${id} .message-actions`).getByRole('button', { name: 'Remove bookmark' }).waitFor()

  await p.getByRole('button', { name: /^Inbox/ }).click()
  const inbox = p.locator('.side-panel')
  expect(await inbox.locator('.panel-section', { hasText: 'Bookmarks' }).locator('.num').innerText()).toBe('1')
  const row = inbox.locator('.reminder-row', { hasText: 'The release checklist lives here.' })
  expect(await row.locator('.reminder-where').innerText()).toBe('#general')
  await row.getByRole('button', { name: 'Remove bookmark' }).click()
  await row.waitFor({ state: 'detached' })
  await expect.poll(saved).toEqual([])
  await p.keyboard.press('Escape')
  await menu(p, id)
  await p.getByRole('menuitem', { name: 'Bookmark Message', exact: true }).waitFor()
  await p.context().close()
}, 45_000)

check('a bookmark made while the state reloads is kept when the older answer arrives', async () => {
  const id = await post('Saved during a reload.')
  const p = await open()
  await p.locator(`#m-${id}`).waitFor()
  // The list is read before the bookmark exists and handed to the page after it.
  let release = () => {}
  const held = new Promise<void>((resolve) => { release = resolve })
  let stale = true
  await p.route('**/client/bookmarks', async (route) => {
    if (!stale) return route.continue()
    stale = false
    const response = await route.fetch()
    await held
    await route.fulfill({ response })
  })
  const asked = p.waitForRequest((r) => r.url().endsWith('/client/bookmarks') && r.method() === 'GET')
  reload()
  await asked
  await menu(p, id)
  await p.getByRole('menuitem', { name: 'Bookmark Message', exact: true }).click()
  await expect.poll(saved).toEqual([id])
  await p.locator(`#m-${id}`).hover()
  const filled = p.locator(`#m-${id} .message-actions`).getByRole('button', { name: 'Remove bookmark' })
  await filled.waitFor()
  const again = p.waitForResponse((r) => r.url().endsWith('/client/bookmarks') && r.request().method() === 'GET')
  release()
  await again
  await p.waitForTimeout(300)
  expect(await filled.count()).toBe(1)
  await owner.json(`/client/bookmarks/${general}/${id}`, { method: 'DELETE' })
  await p.context().close()
}, 45_000)

check('a bookmarks load that failed is tried again on the next state load', async () => {
  const id = await post('Menu after a failed load.')
  let fail = true
  const p = await open((page) => page.route('**/client/bookmarks', (route) => (fail ? route.fulfill({ status: 500, contentType: 'application/json', body: '{"message":"busy"}' }) : route.continue())))
  await menu(p, id)
  expect(await p.getByRole('menuitem', { name: 'Bookmark Message', exact: true }).count()).toBe(0)
  await p.keyboard.press('Escape')
  fail = false
  const loaded = p.waitForResponse((r) => r.url().endsWith('/client/bookmarks') && r.ok())
  reload()
  await loaded
  await menu(p, id)
  await p.getByRole('menuitem', { name: 'Bookmark Message', exact: true }).waitFor()
  await p.context().close()
}, 45_000)
