// iPhone app: a tap on the status bar ("vocorum:status-tap" from the shell) scrolls the list in
// front to its top, as iOS does: the chat, the channel list, a panel, a page, settings.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { chromium, type Browser, type Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { LOGIN, pairedDevice, startTestHub, visit } from './helpers.ts'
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
let chat = ''

beforeAll(async () => {
  if (!ready) return
  fs.mkdirSync(shots, { recursive: true })
  t = await startTestHub()
  await t.hub.stop()
  hub = new Hub({ paths: t.paths, config: t.config, port: 0, webDir })
  await hub.start()
  demo = await startDemoBot(hub)
  owner = await pairedDevice(hub, 'status-tap')
  const ch = await demo.kimaki.guild.channels.create({ name: 'status-tap', parent: demo.kimaki.parentId })
  for (let i = 0; i < 40; i++) await ch.send(`Note ${i} <@${hub.options.config.ownerUserId}>\nA second line, so the chat runs several screens.`)
  for (let i = 0; i < 16; i++) await (await ch.threads.create({ name: `Thread ${i}` })).send(`In thread ${i}`)
  for (let i = 0; i < 20; i++) await demo.kimaki.guild.channels.create({ name: `more-${i}`, parent: demo.kimaki.parentId })
  chat = ch.id
  browser = await chromium.launch({ executablePath })
}, 120_000)

afterAll(async () => {
  if (!ready) return
  await browser?.close()
  await demo?.stop()
  await hub?.stop()
  fs.rmSync(t.paths.root, { recursive: true, force: true })
})

async function phone(reduced = false) {
  const ctx = await browser.newContext({ viewport: { width: 402, height: 874 }, deviceScaleFactor: 3, hasTouch: true, isMobile: true, colorScheme: 'dark', reducedMotion: reduced ? 'reduce' : 'no-preference', extraHTTPHeaders: { 'tailscale-user-login': LOGIN }, serviceWorkers: 'block' })
  const cookie = owner.cookie!, split = cookie.indexOf('=')
  await ctx.addCookies([{ name: cookie.slice(0, split), value: cookie.slice(split + 1), url: owner.origin.replace('http:', 'https:') + '/', secure: true, httpOnly: true }])
  const page = await ctx.newPage()
  page.setDefaultTimeout(10_000)
  await visit(page, `${owner.origin}/#/c/${chat}`)
  await page.locator('.chat-history .message', { hasText: 'Note 39' }).waitFor()
  return page
}

// Scroll `sel` well down, tap the status bar, and return what it did: [smallest scrollTop
// reached, frames spent moving, scrollTop of every other scroller before and after].
async function tap(page: Page, sel: string) {
  await page.locator(sel).first().waitFor()
  return page.evaluate(async (sel) => {
    const el = document.querySelector(sel)!
    el.scrollTop = Math.min(el.scrollHeight - el.clientHeight, el.scrollTop + 600)
    await new Promise((r) => setTimeout(r, 300))
    const start = el.scrollTop
    const others = [...document.querySelectorAll('*')].filter((o) => o !== el && o.scrollTop > 0)
    const before = others.map((o) => o.scrollTop)
    let low = start, frames = 0
    const watch = () => { low = Math.min(low, el.scrollTop); if (el.scrollTop !== start && el.scrollTop > 0) frames++ }
    el.addEventListener('scroll', watch)
    window.dispatchEvent(new Event('vocorum:status-tap'))
    await new Promise((r) => setTimeout(r, 1200))
    el.removeEventListener('scroll', watch)
    return { start, low: Math.round(low), frames, others: others.map((o, i) => o.scrollTop === before[i]) }
  }, sel)
}

test.skipIf(!ready)('the chat, the channel list, panels, pages and settings each go to their top, smoothly', async () => {
  const page = await phone()
  const expectTop = async (sel: string, name: string) => {
    const r = await tap(page, sel)
    expect(r.start, `${name} was scrolled down first`).toBeGreaterThan(40)
    expect(r.low, `${name} reached its top`).toBeLessThanOrEqual(1)
    expect(r.frames, `${name} moved smoothly`).toBeGreaterThan(2)
    expect(r.others.every(Boolean), `nothing else under ${name} moved`).toBe(true)
  }
  // The chat: to the top of what is loaded.
  await page.locator('.chat .messages').evaluate((el) => (el.scrollTop = el.scrollHeight))
  await expectTop('.app > .chat .messages', 'the chat')
  await page.screenshot({ path: path.join(shots, 'status-tap-chat.png') })
  // An open panel's list, over the chat: Search results, then Threads.
  await page.locator('.chat-header [aria-label="Search messages"]:visible').first().tap()
  await page.locator('.side-panel input').fill('Note')
  await page.keyboard.press('Enter')
  await expect.poll(() => page.locator('.side-panel .result').count(), { timeout: 10_000 }).toBeGreaterThan(10)
  await expectTop('.side-panel .panel-body', 'Search results')
  await page.locator('.side-panel .panel-back').tap()
  await page.locator('.side-panel').waitFor({ state: 'detached' })
  await page.locator('.chat-header .chat-title').tap()
  await page.locator('.sheet-layer button', { hasText: 'Threads' }).first().tap()
  await page.locator('.side-panel', { hasText: 'Thread 15' }).waitFor()
  await page.waitForTimeout(500)
  await page.evaluate(() => [...document.querySelectorAll('.side-panel *')].find((e) => e.scrollHeight > e.clientHeight + 100 && /auto|scroll/.test(getComputedStyle(e).overflowY))?.setAttribute('data-probe', 'threads'))
  await expectTop('[data-probe="threads"]', 'Threads')
  await page.locator('.side-panel .panel-back').tap()
  await page.locator('.side-panel').waitFor({ state: 'detached' })
  // The channel list.
  await page.locator('.chat-header .menu').tap()
  await page.locator('.sidebar.open').waitFor()
  await page.waitForTimeout(500)
  await page.evaluate(() => [...document.querySelectorAll('.sidebar.open *')].find((e) => e.scrollHeight > e.clientHeight + 100 && /auto|scroll/.test(getComputedStyle(e).overflowY) && e.getBoundingClientRect().width > 200)?.setAttribute('data-probe', 'list'))
  await expectTop('[data-probe="list"]', 'the channel list')
  // A page: Mentions, many of them.
  await page.locator('.rail [aria-label^="Mentions"]').tap()
  await page.locator('.chat.overview, .app > .chat', { hasText: 'Note 0' }).first().waitFor()
  await page.waitForTimeout(500)
  await page.evaluate(() => [...document.querySelectorAll('.app > .chat *')].find((e) => e.scrollHeight > e.clientHeight + 100 && /auto|scroll/.test(getComputedStyle(e).overflowY))?.setAttribute('data-probe', 'mentions'))
  await expectTop('[data-probe="mentions"]', 'Mentions')
  // Settings.
  await page.locator('.chat-header .menu').tap()
  await page.locator('.sidebar.open').waitFor()
  await page.getByRole('button', { name: 'Settings', exact: true }).tap()
  await page.getByRole('button', { name: 'User settings' }).tap()
  await page.locator('.settings-layer .settings-phone-list').waitFor()
  await page.waitForTimeout(500)
  await expectTop('.settings-layer .settings-phone-list', 'settings')
  await page.context().close()
})

test.skipIf(!ready)('reduced motion: straight to the top', async () => {
  const page = await phone(true)
  await page.locator('.chat .messages').evaluate((el) => (el.scrollTop = el.scrollHeight))
  const r = await tap(page, '.app > .chat .messages')
  expect(r.low).toBeLessThanOrEqual(1)
  expect(r.frames).toBe(0)
  await page.context().close()
})
