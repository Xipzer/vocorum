// Phones: the keyboard goes down with the view it was for, as on Discord's app. After every view
// change (Back to the list, a chat pushed or popped on the chat stack, a swipe back, the list
// swiped open, a route change, a sheet, a panel, settings) no field keeps the focus: not the
// message box, not one the change left off screen or in a still copy of a chat.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { chromium, type Browser, type Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { LOGIN, pairedDevice, startTestHub, visit, NO_CHAT } from './helpers.ts'
import { startDemoBot } from './demo-bot.ts'
import { Hub } from '../src/hub.ts'

const webDir = process.env['VOCORUM_REVIEW_WEB'] ?? path.resolve(import.meta.dirname, '../web/dist')
const shots = process.env['HUB_SCREENSHOTS'] ?? path.join(os.tmpdir(), 'hub-screenshots')
const cache = path.join(os.homedir(), '.cache/ms-playwright')
const executablePath = process.env['PLAYWRIGHT_CHROMIUM'] ?? (fs.existsSync(cache) ? fs.readdirSync(cache)
  .filter(s => /^chromium-\d+$/.test(s)).sort((a, b) => Number(b.slice(9)) - Number(a.slice(9)))
  .map(s => path.join(cache, s, 'chrome-linux64/chrome')).find(s => fs.existsSync(s)) : undefined)
const ready = Boolean(executablePath && fs.existsSync(path.join(webDir, 'index.html')))

let t: Awaited<ReturnType<typeof startTestHub>>
let hub: Hub
let demo: Awaited<ReturnType<typeof startDemoBot>>
let owner: Awaited<ReturnType<typeof pairedDevice>>
let browser: Browser
let a = '', b = ''

beforeAll(async () => {
  if (!ready) return
  fs.mkdirSync(shots, { recursive: true })
  t = await startTestHub()
  await t.hub.stop()
  hub = new Hub({ paths: t.paths, config: t.config, port: 0, webDir })
  await hub.start()
  demo = await startDemoBot(hub)
  owner = await pairedDevice(hub, 'kb-blur')
  const ca = await demo.kimaki.guild.channels.create({ name: 'blur-a', parent: demo.kimaki.parentId })
  const cb = await demo.kimaki.guild.channels.create({ name: 'blur-b', parent: demo.kimaki.parentId })
  for (let i = 0; i < 20; i++) await ca.send(`Alpha ${i}\nA second line in A.`)
  for (let i = 0; i < 20; i++) await cb.send(`Bravo ${i}\nA second line in B.`)
  await cb.send(`<@${hub.options.config.ownerUserId}> a mention in B`)
  a = ca.id
  b = cb.id
  browser = await chromium.launch({ executablePath })
}, 120_000)

afterAll(async () => {
  if (!ready) return
  await browser?.close()
  await demo?.stop()
  await hub?.stop()
  fs.rmSync(t.paths.root, { recursive: true, force: true })
})

async function phone(at: string, reduced = false) {
  const ctx = await browser.newContext({ viewport: { width: 402, height: 874 }, deviceScaleFactor: 3, hasTouch: true, isMobile: true, colorScheme: 'dark', reducedMotion: reduced ? 'reduce' : 'no-preference', extraHTTPHeaders: { 'tailscale-user-login': LOGIN }, serviceWorkers: 'block' })
  const cookie = owner.cookie!, split = cookie.indexOf('=')
  await ctx.addCookies([{ name: cookie.slice(0, split), value: cookie.slice(split + 1), url: owner.origin.replace('http:', 'https:') + '/', secure: true, httpOnly: true }])
  const page = await ctx.newPage()
  page.setDefaultTimeout(10_000)
  // As on an iPhone, a tapped button or link does not take the focus: a field keeps it (and the
  // keyboard stays up) unless the app lets it go.
  await page.addInitScript(() => document.addEventListener('mousedown', (e) => { if ((e.target as Element).closest?.('button, a, [role=button], [role=menuitem]')) e.preventDefault() }, true))
  await visit(page, `${owner.origin}/#/c/${at}`)
  await page.locator('.chat-history .message').first().waitFor()
  return page
}
const hash = (page: Page) => page.evaluate(() => location.hash)
// Settled: no slide running and no copy of a chat left on the page.
const settled = (page: Page) => page.waitForFunction(() => !document.querySelector('.chat-ghost') && document.documentElement.dataset['stack'] === undefined && document.getAnimations().every((x) => x.playState !== 'running' || x instanceof CSSAnimation))
const link = async (page: Page, to: string) => {
  await page.evaluate((to) => { location.hash = to }, to)
  await page.waitForFunction((to) => location.hash === to && !document.querySelector('.sidebar.open'), to)
  await settled(page)
}
const back = async (page: Page) => {
  await page.locator('.chat-header .menu').first().tap()
  await settled(page)
}
const atList = (page: Page) => page.locator('.sidebar.open').waitFor()


// What has the focus: a field (the keyboard would stay up) or not.
const field = (page: Page) => page.evaluate(() => {
  const el = document.activeElement
  return el instanceof HTMLElement && el.matches('textarea, input, select, [contenteditable=true]') ? `${el.tagName.toLowerCase()}${el.className ? '.' + String(el.className).split(' ')[0] : ''}` : null
})
const type = async (page: Page) => {
  await page.locator('.composer textarea').tap()
  await page.locator('.composer textarea').fill('half a thought')
  expect(await field(page)).toBe('textarea')
}
// Past the 450 ms in which a field still sliding in is let be.
const after = (page: Page) => page.waitForTimeout(500)
const swipe = (page: Page, to: number) => page.evaluate(async (to) => {
  const y = innerHeight / 2
  const target = document.elementFromPoint(40, y)!
  const send = (kind: string, x: number) => {
    const touch = new Touch({ identifier: 1, target, clientX: x, clientY: y })
    const down = kind === 'touchend' ? [] : [touch]
    target.dispatchEvent(new TouchEvent(kind, { bubbles: true, cancelable: true, composed: true, touches: down, targetTouches: down, changedTouches: [touch] }))
  }
  send('touchstart', 40)
  for (let i = 1; i <= 10; i++) { send('touchmove', 40 + ((to - 40) * i) / 10); await new Promise((r) => setTimeout(r, 40)) }
  send('touchend', to)
}, to)

test.skipIf(!ready)('phone: Back to the list, the stack pushed and popped, and a route change take the keyboard down', async () => {
  const page = await phone(a)
  // Back to the list.
  await type(page)
  await back(page)
  await atList(page)
  await after(page)
  expect(await field(page), 'Back to the list').toBe(null)
  // A chat pushed over another (a link or notification).
  await page.locator('.sidebar .channel', { hasText: 'blur-a' }).first().tap()
  await settled(page)
  await type(page)
  await link(page, `#/c/${b}`)
  await after(page)
  expect(await field(page), 'a chat pushed').toBe(null)
  // Popped back to the one before.
  await type(page)
  await back(page)
  expect(await hash(page)).toBe(`#/c/${a}`)
  await after(page)
  expect(await field(page), 'a chat popped').toBe(null)
  // Any other route: the overview.
  await type(page)
  await page.evaluate((page) => { location.hash = page }, NO_CHAT)
  await settled(page)
  await after(page)
  expect(await field(page), 'to the overview').toBe(null)
  await page.context().close()
}, 90_000)

test.skipIf(!ready)('phone: a swipe back through the stack and a swipe to the list take the keyboard down', async () => {
  const page = await phone(a)
  await link(page, `#/c/${b}`)
  await type(page)
  await swipe(page, 300)
  await page.waitForFunction((a) => location.hash === `#/c/${a}`, a)
  await settled(page)
  await after(page)
  expect(await field(page), 'swiped back to the chat before').toBe(null)
  // Nothing left on the stack: the swipe shows the list.
  await type(page)
  await swipe(page, 300)
  await atList(page)
  await after(page)
  expect(await field(page), 'swiped to the list').toBe(null)
  await page.context().close()
}, 90_000)

test.skipIf(!ready)('phone: a sheet, a panel and settings take the keyboard down', async () => {
  const page = await phone(a)
  // The chat's sheet.
  await type(page)
  await page.locator('.chat-header .chat-title').tap()
  await page.getByRole('button', { name: 'More options' }).tap()
  await page.locator('.sheet').first().waitFor()
  expect(await field(page), 'a sheet').toBe(null)
  // A panel chosen from it, with the box holding the focus again as the sheet goes.
  await page.locator('.composer textarea').evaluate((el) => (el as HTMLTextAreaElement).focus())
  await page.getByRole('menuitem', { name: 'Pinned messages' }).or(page.getByRole('button', { name: 'Pinned messages' })).first().tap()
  await page.locator('.side-panel, .panel, [role=dialog]').first().waitFor()
  await after(page)
  expect(await field(page), 'a panel').toBe(null)
  await page.context().close()
  // Settings, from the list's search field.
  const list = await phone(a)
  await back(list)
  await atList(list)
  await list.getByLabel('Search sessions').tap()
  expect(await field(list)).toBe('input')
  await list.getByRole('button', { name: 'Settings', exact: true }).tap()
  await after(list)
  expect(await field(list), 'settings menu').toBe(null)
  await list.context().close()
}, 90_000)
