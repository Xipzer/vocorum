// The slash command list as Discord's desktop one: the app's name as its section's heading, rows
// with the app's picture, the name over its description and the app's name at the end, loose
// matching best first, arrows that wrap and keep the marked row in view, and a list that scrolls
// past eight rows. On a phone the same rows fit the width and stay a finger's height.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { chromium, type Browser, type Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { Client, GatewayIntentBits, type TextChannel } from 'discord.js'
import { Hub } from '../src/hub.ts'
import { LOGIN, pairedDevice, startTestHub, type TestDevice, visit } from './helpers.ts'

const webDir = process.env['VOCORUM_REVIEW_WEB'] ?? path.resolve(import.meta.dirname, '../web/dist')
const cache = path.join(os.homedir(), '.cache/ms-playwright')
const chrome = process.env['PLAYWRIGHT_CHROMIUM'] ?? (fs.existsSync(cache) ? fs.readdirSync(cache).sort().reverse().map((d) => path.join(cache, d, 'chrome-linux64/chrome')).find((f) => fs.existsSync(f)) : undefined)
const ready = Boolean(chrome && fs.existsSync(path.join(webDir, 'index.html')))
const shots = process.env['HUB_SCREENSHOTS']

const COMMANDS = [
  { name: 'login', description: 'Connect a provider', options: [{ type: 3, name: 'provider', description: 'which one' }] },
  { name: 'log-export', description: 'Save the session as a file' },
  { name: 'catalog', description: 'List every item' },
  { name: 'accounts', description: 'Show saved logins and tokens' },
  { name: 'status', description: 'Queues, logs and controls' },
  { name: 'history', description: 'Older log entries for this channel' },
  { name: 'trace', description: 'Follow a run step by step in its log' },
  { name: 'audit', description: 'Who did what, from the log' },
  { name: 'errors', description: 'The log of failed runs' },
  { name: 'tidy', description: 'Clear the backlog' },
  { name: 'ping', description: 'Check the hub answers' },
]
const ORDER = ['log-export', 'login', 'catalog', 'accounts', 'audit', 'errors', 'history', 'status', 'trace', 'tidy']

let t: Awaited<ReturnType<typeof startTestHub>>
let owner: TestDevice
let browser: Browser
let bot: Client
let general: { id: string }

beforeAll(async () => {
  if (!ready) return
  t = await startTestHub({ extensions: [] }); await t.hub.stop(); t.hub = new Hub({ paths: t.paths, config: t.config, port: 0, webDir, extensions: [] }); await t.hub.start()
  owner = await pairedDevice(t.hub); browser = await chromium.launch({ executablePath: chrome })
  const minted = await t.hub.store.addBot('desktop'); await t.hub.reload()
  bot = new Client({ intents: [GatewayIntentBits.Guilds], rest: { api: `${t.hub.localUrl}/api`, version: '10' } })
  const up = new Promise<void>((resolve) => bot.once('clientReady', () => resolve()))
  await bot.login(`${minted.clientId}:${minted.secret}`); await up
  await bot.application!.commands.set(COMMANDS, t.config.guildId)
  general = (await owner.json('/client/state')).channels.find((c: { name: string }) => c.name === 'general')
}, 60_000)

afterAll(async () => {
  if (!ready) return
  await browser.close(); await bot.destroy(); await t.cleanup()
})

async function open(phone: boolean, pending?: Promise<void>): Promise<Page> {
  const c = await browser.newContext({ viewport: phone ? { width: 390, height: 844 } : { width: 1440, height: 900 }, ...(phone && { hasTouch: true, isMobile: true, deviceScaleFactor: 3 }), extraHTTPHeaders: { 'tailscale-user-login': LOGIN }, serviceWorkers: 'block', reducedMotion: 'reduce' })
  const k = owner.cookie!.indexOf('=')
  await c.addCookies([{ name: owner.cookie!.slice(0, k), value: owner.cookie!.slice(k + 1), url: owner.origin.replace('http:', 'https:') + '/', secure: true, httpOnly: true }])
  const p = await c.newPage(); p.setDefaultTimeout(8000)
  if (process.env['ART_DARK']) await p.addInitScript(() => localStorage.setItem('theme', 'dark'))
  if (pending) await p.route('**/client/avatars/**', async route => {
    await pending
    await route.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><circle cx="16" cy="16" r="16" fill="blue"/></svg>' })
  })
  await visit(p, `${owner.origin}/#/c/${general.id}`)
  return p
}

const box = (el: Element) => { const r = el.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height } }

test.skipIf(!ready)('X043: the app’s picture comes into its place in the slash rows and tabs, with no colour before it that says there is none', async () => {
  let release!: () => void
  const p = await open(true, new Promise<void>(resolve => { release = resolve }))
  try {
    await p.getByPlaceholder('Message #general').fill('/log')
    const marks = p.locator('.palette.commands .avatar')
    await marks.first().waitFor()
    const positions = () => marks.evaluateAll(els => els.map(el => el.getBoundingClientRect().toJSON()))
    const before = await positions()
    expect(before.length).toBeGreaterThan(1)
    if (process.env['ART_SHOTS']) await p.screenshot({ path: `${process.env['ART_SHOTS']}/slash.png` })
    expect(await p.locator('.palette.commands .avatar.plain').count()).toBe(0)
    release()
    await expect.poll(() => p.locator('.palette.commands img').evaluateAll(els => els.filter(el => (el as HTMLImageElement).naturalWidth).length)).toBe(before.length)
    expect(await positions()).toEqual(before)
  } finally { release(); await p.context().close() }
})

test.skipIf(!ready)('desktop: heading, two-line rows with the app, loose matching best first, keys and scrolling', async () => {
  const p = await open(false)
  const input = p.getByPlaceholder('Message #general')
  await input.fill('/log')
  const list = p.getByRole('listbox', { name: 'Commands' })
  await list.getByRole('option').first().waitFor()
  if (shots) await p.screenshot({ path: path.join(shots, 'slash-list-desktop.png') })
  const names = () => list.locator('.slash-name').allTextContents()
  const marked = () => list.getByRole('option', { selected: true }).locator('.slash-name').textContent()

  const heads = await p.locator('.palette.commands .commands-head').allInnerTexts()
  expect(heads.length).toBe(1)
  expect(await names()).toEqual(ORDER.map((n) => `/${n}`))

  const geometry = await p.evaluate(() => {
    const palette = document.querySelector('.palette.commands')!, composer = (palette as HTMLElement).offsetParent!, head = palette.querySelector('.commands-head')!, scroller = palette.querySelector('.commands-list')!
    const rows = [...palette.querySelectorAll('.slash-item')].map((row) => ({ row: row.getBoundingClientRect().toJSON(), avatar: row.querySelector('.avatar')?.getBoundingClientRect().toJSON(), name: row.querySelector('.slash-name')!.getBoundingClientRect().toJSON(), description: row.querySelector('.command-description')!.getBoundingClientRect().toJSON(), app: row.querySelector('.command-app')?.getBoundingClientRect().toJSON(), appText: row.querySelector('.command-app')?.textContent, nameSize: getComputedStyle(row.querySelector('.slash-name')!).fontSize, descriptionSize: getComputedStyle(row.querySelector('.command-description')!).fontSize }))
    return { palette: palette.getBoundingClientRect().toJSON(), composer: { width: composer.clientWidth }, head: head.getBoundingClientRect().toJSON(), scroll: scroller.scrollHeight > scroller.clientHeight, rows }
  }) as { palette: DOMRect; composer: { width: number }; head: DOMRect; scroll: boolean; rows: Array<{ row: DOMRect; avatar?: DOMRect; name: DOMRect; description: DOMRect; app?: DOMRect; appText?: string; nameSize: string; descriptionSize: string }> }
  expect(Math.round(geometry.head.height)).toBe(43)
  expect(Math.round(geometry.palette.width)).toBe(Math.round(geometry.composer.width) - 16)
  expect(geometry.palette.height).toBeLessThanOrEqual(507)
  expect(geometry.scroll).toBe(true)
  for (const r of geometry.rows) {
    expect(Math.round(r.row.height)).toBe(56)
    expect(Math.round(r.avatar!.width)).toBe(32)
    expect(Math.round(r.avatar!.left - r.row.left)).toBe(15)
    expect(Math.round(r.name.left - r.avatar!.right)).toBe(16)
    expect(r.description.top).toBeGreaterThanOrEqual(r.name.bottom - 1)
    expect(Math.round(r.row.right - r.app!.right)).toBe(15)
    expect(r.appText).toBeTruthy()
    expect([r.nameSize, r.descriptionSize]).toEqual(['16px', '12px'])
  }
  expect([...new Set(geometry.rows.map((r) => r.appText))]).toEqual(heads)

  // Up from the first wraps to the last and brings it into view; Down wraps back.
  const inView = () => p.evaluate(() => {
    const palette = document.querySelector('.palette.commands .commands-list')!.getBoundingClientRect(), row = document.querySelector('.palette.commands [aria-selected=true]')!.getBoundingClientRect()
    return row.top >= palette.top - 1 && row.bottom <= palette.bottom + 1
  })
  expect(await marked()).toBe('/log-export')
  await input.press('ArrowUp')
  await expect.poll(marked).toBe('/tidy')
  await expect.poll(inView).toBe(true)
  await input.press('ArrowDown')
  await expect.poll(marked).toBe('/log-export')
  await expect.poll(inView).toBe(true)
  await input.press('ArrowDown')
  await input.press('ArrowDown')
  await expect.poll(marked).toBe('/catalog')
  // Typing more starts the mark again at the best match.
  await input.press('i')
  await expect.poll(names).toEqual(['/login', '/accounts'])
  expect(await marked()).toBe('/login')
  // Escape closes the list until the text changes.
  await input.press('Escape')
  await expect.poll(() => list.count()).toBe(0)
  await input.press('n')
  await expect.poll(marked).toBe('/login')
  // Tab takes the marked command: it stays in the box, its options over it.
  await input.press('Tab')
  await expect.poll(() => p.locator('.slash-head-name').textContent()).toBe('/login')
  expect(await input.inputValue()).toBe('/login ')
  await p.locator('.slash-pill', { hasText: 'provider' }).waitFor()
  await p.context().close()
}, 60_000)

test.skipIf(!ready)('a command with an unknown outcome survives reload without running twice', async () => {
  const p = await open(false)
  try {
    let attempts = 0
    await p.route('**/client/commands', route => route.request().method() !== 'POST' ? route.continue() : ++attempts === 1 ? route.fulfill({ status: 503 }) : route.fulfill({ json: { acknowledged: true, interactionId: '234567890123456789' } }))
    const input = p.getByPlaceholder('Message #general')
    await input.fill('/tidy')
    await p.getByRole('option', { name: /\/tidy/ }).first().click()
    await input.press('Enter')
    await expect.poll(() => attempts).toBe(1)
    await p.locator('.slash-error').waitFor()
    await p.reload()
    await input.waitFor()
    const review = p.getByRole('button', { name: 'Review /tidy' })
    await expect.poll(() => review.isVisible()).toBe(true)
    await review.click()
    expect(await input.inputValue()).toContain('/tidy')
    expect(attempts).toBe(1)
    await input.press('Enter')
    await expect.poll(() => attempts).toBe(2)
    await expect.poll(() => input.inputValue()).toBe('')
    await p.reload()
    await input.waitFor()
    expect(await review.count()).toBe(0)
  } finally { await p.context().close() }
}, 45_000)

test.skipIf(!ready)('desktop: Enter takes the best match, and the next one runs it', async () => {
  const p = await open(false)
  const input = p.getByPlaceholder('Message #general')
  await input.fill('/backl')
  await p.getByRole('listbox', { name: 'Commands' }).getByRole('option', { name: /\/tidy/, selected: true }).waitFor()
  // Also with no options it waits in the box, as on Discord.
  const posted: string[] = []
  p.on('request', (r) => { if (r.method() === 'POST' && new URL(r.url()).pathname === '/client/commands') posted.push(r.postDataJSON().name) })
  await input.press('Enter')
  await p.locator('.slash-head').waitFor()
  expect([await input.inputValue(), posted]).toEqual(['/tidy ', []])
  await input.press('Enter')
  await expect.poll(() => posted).toEqual(['tidy'])
  await p.context().close()
}, 60_000)

// At rest the list ends on a whole row: none half under the apps along its foot (Theme Chrome sweep,
// phone portrait, "/ search" cut by the V and W tabs). It still scrolls to the rest.
for (const phone of [true, false]) test.skipIf(!ready)(`${phone ? 'phone' : 'desktop'}: the list ends on a whole row, none cut by the apps under it`, async () => {
  const p = await open(phone)
  await p.locator('.composer textarea').first().fill('/')
  const list = p.getByRole('listbox', { name: 'Commands' })
  await list.getByRole('option').first().waitFor()
  const cut = () => list.evaluate((el) => {
    const end = el.getBoundingClientRect().bottom
    const rows = [...el.children].map((r) => r.getBoundingClientRect()).filter((r) => r.top < end - 0.5)
    return { scrolls: el.scrollHeight > el.clientHeight + 1, cut: rows.filter((r) => r.bottom > end + 0.5).length, shown: rows.length }
  })
  await expect.poll(async () => (await cut()).cut).toBe(0)
  const at = await cut()
  expect(at.scrolls).toBe(true)
  expect(at.shown).toBeGreaterThan(2)
  if (shots) await p.screenshot({ path: path.join(shots, `slash-list-end-${phone ? 'phone' : 'desktop'}.png`) })
  await p.context().close()
}, 60_000)

for (const phone of [true, false]) test.skipIf(!ready)(`${phone ? 'phone' : 'desktop'}: the list stays at its end, whatever the box draws anew`, async () => {
  const p = await open(phone)
  await p.locator('.composer textarea').first().fill('/')
  const list = p.getByRole('listbox', { name: 'Commands' })
  await list.getByRole('option').first().waitFor()
  const left = () => list.evaluate((el) => Math.round(el.scrollHeight - el.clientHeight - el.scrollTop))
  await list.evaluate((el) => { el.scrollTop = el.scrollHeight })
  expect(await left()).toBe(0)
  // Something else arrives, and the box is drawn again.
  await bot.channels.fetch(general.id).then((c) => (c as TextChannel).send('meanwhile'))
  await p.getByText('meanwhile').first().waitFor()
  await p.waitForTimeout(300)
  expect(await left()).toBe(0)
  if (!phone) {
    // Pointed at: the last row, and the one cut at the top.
    const at = (await list.boundingBox())!
    for (const y of [at.y + at.height - 20, at.y + at.height - 26, at.y + 4, at.y + 6]) await p.mouse.move(at.x + 200, y)
    await p.waitForTimeout(300)
    expect(await left()).toBe(0)
  }
  // Another height: still at the end.
  await p.setViewportSize(phone ? { width: 390, height: 700 } : { width: 1440, height: 560 })
  await expect.poll(left).toBe(0)
  await p.context().close()
}, 60_000)

test.skipIf(!ready)('phone: the rows fit the width, keep the app name and stay a finger high', async () => {
  const p = await open(true)
  const input = p.locator('.composer textarea').first()
  await input.fill('/log')
  const list = p.getByRole('listbox', { name: 'Commands' })
  await list.getByRole('option').first().waitFor()
  if (shots) await p.screenshot({ path: path.join(shots, 'slash-list-phone.png') })
  const rows = await p.evaluate(() => [...document.querySelectorAll('.palette.commands .slash-item')].filter((r) => (r as HTMLElement).offsetParent).map((r) => ({ box: r.getBoundingClientRect().toJSON(), overflow: r.scrollWidth - r.clientWidth, app: r.querySelector('.command-app')?.getBoundingClientRect().width ?? 0 })))
  expect(rows.length).toBeGreaterThan(0)
  const palette = await list.evaluate(box)
  expect(palette.left).toBeGreaterThanOrEqual(0)
  expect(palette.right).toBeLessThanOrEqual(390)
  for (const r of rows) {
    expect(r.box.height).toBeGreaterThanOrEqual(44)
    expect(r.overflow).toBeLessThanOrEqual(0)
    expect(r.app).toBeGreaterThan(0)
  }
  await p.context().close()
}, 60_000)
