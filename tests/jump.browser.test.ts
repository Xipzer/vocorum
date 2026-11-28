// Getting back to the newest message. Touch screens get Discord iOS's square button over the
// composer's right edge; a fine pointer keeps the "You're viewing older messages" bar.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { chromium, type Browser, type Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { LOGIN, pairedDevice, startTestHub } from './helpers.ts'
import { startDemoBot } from './demo-bot.ts'
import { Hub } from '../src/hub.ts'

const webDir = process.env['VOCORUM_REVIEW_WEB'] ?? path.resolve(import.meta.dirname, '../web/dist')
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
let thread: string
let channel = 0

beforeAll(async () => {
  if (!ready) return
  t = await startTestHub()
  await t.hub.stop()
  hub = new Hub({ paths: t.paths, config: t.config, port: 0, webDir })
  await hub.start()
  demo = await startDemoBot(hub)
  owner = await pairedDevice(hub, 'jump')
  const long = await demo.kimaki.threads.create({ name: 'A long thread to scroll back through' })
  for (let i = 0; i < 40; i++) await long.send(`Entry ${i}\nThe second line of entry ${i}.\nAnd a third line, so the thread runs several screens.`)
  thread = long.id
  browser = await chromium.launch({ executablePath })
}, 90_000)

afterAll(async () => {
  if (!ready) return
  await browser?.close()
  await demo?.stop()
  await hub?.stop()
  fs.rmSync(t.paths.root, { recursive: true, force: true })
})

// unfocused: the window is behind another one, so the app reads nothing by itself (it reads a
// chat only while its window has focus) and only what the person does marks it read.
async function open(viewport: { width: number; height: number }, touch: boolean, channelId: string, { unfocused = false } = {}) {
  const ctx = await browser.newContext({ viewport, hasTouch: touch, isMobile: touch, colorScheme: 'dark', reducedMotion: 'reduce', extraHTTPHeaders: { 'tailscale-user-login': LOGIN }, serviceWorkers: 'block' })
  const cookie = owner.cookie!, split = cookie.indexOf('=')
  await ctx.addCookies([{ name: cookie.slice(0, split), value: cookie.slice(split + 1), url: owner.origin.replace('http:', 'https:') + '/', secure: true, httpOnly: true }])
  const page = await ctx.newPage()
  page.setDefaultTimeout(10_000)
  if (unfocused) {
    // A new document gets Playwright's focus emulation back, so start on another chat, put the
    // window behind, then move to this chat inside the app.
    await page.goto(`${owner.origin}/#/c/${thread}`)
    await page.locator('.chat-history .message').first().waitFor()
    await (await ctx.newCDPSession(page)).send('Emulation.setFocusEmulationEnabled', { enabled: false })
    await (await ctx.newPage()).bringToFront()
    expect(await page.evaluate(() => document.hasFocus())).toBe(false)
    await page.evaluate(id => { location.hash = `#/c/${id}` }, channelId)
    await page.locator('.chat-history .message', { hasText: 'Reading 28' }).waitFor()
    return page
  }
  await page.goto(`${owner.origin}/#/c/${channelId}`)
  await page.locator('.chat-history .message').first().waitFor()
  return page
}
// A channel read up to its third message, then 26 more: "26 new messages since <the fourth's time>".
async function unreadChannel() {
  const ch = await demo.kimaki.guild.channels.create({ name: `catch-up-${channel++}`, parent: demo.kimaki.parentId })
  const sent = []
  for (let i = 0; i < 29; i++) sent.push(await ch.send(`Reading ${i}\nA second line for reading ${i}.\nA third line, so the new ones run past a screen.`))
  await owner.json('/client/read', { method: 'PUT', json: { read: { [ch.id]: sent[2]!.id } } })
  return { id: ch.id, read: sent[2]!, first: sent[3]!, last: sent.at(-1)! }
}
const readTo = async (id: string) => (await hub.store.readState(t.config.ownerUserId))[id]
const scrollDown = (page: Page) => page.locator('.messages').evaluate(el => { el.scrollTop = el.scrollHeight; el.dispatchEvent(new Event('scroll')) })
const scrollUp = (page: Page) => page.locator('.messages').evaluate(el => { el.scrollTop = 0; el.dispatchEvent(new Event('scroll')) })
const fromBottom = (page: Page) => page.locator('.messages').evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop)
// Conditions are checked in the page on every animation frame, however late frames come;
// hub-side ones are polled for as long as a busy machine may need.
const atBottom = (page: Page) => page.waitForFunction(() => { const el = document.querySelector('.messages'); return !!el && el.scrollHeight - el.clientHeight - el.scrollTop < 4 }, null, { polling: 'raf' })
const gone = (page: Page, selector: string) => page.waitForFunction(s => !document.querySelector(s), selector, { polling: 'raf' })
const inView = (page: Page, id: string) => page.waitForFunction(id => { const r = document.getElementById(`m-${id}`)?.getBoundingClientRect(); return !!r && r.top >= 0 && r.bottom <= innerHeight }, id, { polling: 'raf' })
const hubPoll = { timeout: 15_000 }
// A number of the page's own animation frames: a settle that scales with how fast the page runs.
const frames = (page: Page, n: number) => page.evaluate(n => new Promise<void>(done => { const step = () => (n-- > 0 ? requestAnimationFrame(step) : done()); step() }), n)
// Time on the page's own timers (the app batches its read receipts on these).
const pageWait = (page: Page, ms: number) => page.evaluate(ms => new Promise<void>(done => setTimeout(done, ms)), ms)

test.skipIf(!ready)('touch: a square button over the composer\'s right edge takes you back to the newest message', async () => {
  const page = await open({ width: 390, height: 844 }, true, thread)
  await atBottom(page)
  await gone(page, '.present-button')
  await scrollUp(page)
  const button = page.getByRole('button', { name: 'Jump to present' })
  await button.waitFor()
  expect(await button.count()).toBe(1)
  expect(await page.locator('.present-bar').isVisible()).toBe(false)
  const box = (await button.boundingBox())!
  const composer = (await page.locator('.composer').boundingBox())!
  const pill = (await page.locator('.composer-box').boundingBox())!
  const footer = (await page.locator('.footer').boundingBox())!
  const look = await button.evaluate(el => {
    const s = getComputedStyle(el), f = getComputedStyle(document.querySelector('.composer-box')!)
    return { radius: s.borderTopLeftRadius, border: s.borderTopWidth, fill: s.backgroundColor, boxFill: f.backgroundColor, text: (el as HTMLElement).innerText }
  })
  expect([box.width, box.height]).toEqual([40, 40])
  expect(look).toMatchObject({ radius: '7px', border: '1px', text: '' })
  // In the message box's fill, its right edge on the box's and the composer's.
  expect(look.fill).toBe(look.boxFill)
  expect(box.x + box.width).toBe(composer.x + composer.width)
  expect(box.x + box.width).toBe(pill.x + pill.width)
  // 8px above the footer, so it never sits over the composer or the typing line inside it.
  expect(footer.y - (box.y + box.height)).toBe(8)

  await button.tap()
  await atBottom(page)
  await gone(page, '.present-button')
  await page.context().close()
})

// Discord's iPhone message box: a rounded box floating on the chat, 16pt from each side, 58pt
// tall for one line with 16pt corners, its own fill and rule. It grows upward from a fixed bottom,
// and the newest message clears it, with the keyboard closed and open.
test.skipIf(!ready)('phone: the message box floats on the chat as Discord iOS draws it', async () => {
  const page = await open({ width: 390, height: 844 }, true, thread)
  await atBottom(page)
  const pill = page.locator('.composer-box')
  const shape = () => pill.evaluate(el => {
    const r = el.getBoundingClientRect(), s = getComputedStyle(el), f = getComputedStyle(el.closest('.footer')!)
    return { left: r.left, right: innerWidth - r.right, top: r.top, bottom: r.bottom, height: r.height, radius: s.borderTopLeftRadius, fill: s.backgroundColor, ring: s.boxShadow, footerFill: f.backgroundColor, footerRule: f.borderTopWidth }
  })
  const one = await shape()
  expect(one).toMatchObject({ left: 16, right: 16, height: 58, radius: '16px', footerFill: 'rgba(0, 0, 0, 0)', footerRule: '0px' })
  expect(one.fill).not.toBe('rgba(0, 0, 0, 0)')
  expect(one.ring).toMatch(/ 0px 0px 0px 1px inset$/)
  expect(844 - one.bottom).toBe(10)
  // The newest message sits wholly above the box.
  const lastBottom = () => page.locator('.chat-history .message').last().evaluate(el => el.getBoundingClientRect().bottom)
  expect(await lastBottom()).toBeLessThanOrEqual(one.top)
  // Keyboard open: the box rides 10pt above it and the newest message still clears it.
  await page.locator('.composer textarea').focus()
  await page.setViewportSize({ width: 390, height: 844 - 336 })
  await page.waitForFunction(() => document.documentElement.dataset['keyboard'] === 'open', null, { polling: 'raf' })
  await page.waitForFunction(() => 508 - document.querySelector('.composer-box')!.getBoundingClientRect().bottom === 10, null, { polling: 'raf' })
  await atBottom(page)
  const open1 = await shape()
  expect(await lastBottom()).toBeLessThanOrEqual(open1.top)
  // Three lines: the box grows upward, its bottom and sides stay, Send stays on the last line.
  await page.locator('.composer textarea').fill('One\nTwo\nThree')
  const three = await shape()
  expect(three).toMatchObject({ left: 16, right: 16, bottom: open1.bottom })
  // Three 22pt lines, the first centred 24pt below the top and the last 29pt above the bottom.
  expect(three.height).toBe(24 + 2 * 22 + 29)
  const first = await page.locator('.composer textarea').evaluate(el => el.getBoundingClientRect().top + parseFloat(getComputedStyle(el).paddingTop) + 11)
  expect(first - three.top).toBe(24)
  const send = (await page.getByRole('button', { name: 'Send', exact: true }).boundingBox())!
  expect(send.y + send.height / 2).toBe(three.bottom - 29)
  await atBottom(page)
  expect(await lastBottom()).toBeLessThanOrEqual(three.top)
  await page.context().close()
})

test.skipIf(!ready)('desktop: the older-messages bar stays', async () => {
  const page = await open({ width: 1584, height: 991 }, false, thread)
  await scrollUp(page)
  await page.locator('.present-bar').waitFor()
  expect(await page.locator('.present-button').isVisible()).toBe(false)
  expect(await page.getByRole('button', { name: 'Jump to present' }).count()).toBe(1)
  await page.locator('.present-bar').getByRole('button', { name: 'Jump to present' }).click()
  await atBottom(page)
  await gone(page, '.present-bar')
  await page.context().close()
})

async function newBar(page: Page, first: { id: string; createdAt: Date }) {
  const bar = page.locator('.new-bar')
  await bar.waitFor()
  const time = await page.evaluate(iso => new Date(iso).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', hour12: false }), first.createdAt.toISOString())
  expect(await page.locator('.new-bar-jump').innerText()).toBe(`26 new messages since ${time}`)
  const box = (await bar.boundingBox())!, header = (await page.locator('.chat-header').boundingBox())!, list = (await page.locator('.messages').boundingBox())!
  expect(box.y).toBe(header.y + header.height)
  // Fill and text from the accent tokens, readable at 4.5:1 or better.
  const contrast = await bar.evaluate(el => {
    const s = getComputedStyle(el)
    const lum = (c: string) => { const [r, g, b] = c.match(/\d+(\.\d+)?/g)!.slice(0, 3).map(Number).map(v => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4 }); return 0.2126 * r! + 0.7152 * g! + 0.0722 * b! }
    const [a, b] = [lum(s.backgroundColor), lum(s.color)].sort((x, y) => y - x)
    return (a! + 0.05) / (b! + 0.05)
  })
  expect(contrast).toBeGreaterThanOrEqual(4.5)
  return { bar, box, list }
}

test.skipIf(!ready)('touch: the new-messages bar spans the chat under the header, jumps to the first new message, and its X reads the channel', async () => {
  const { id, first } = await unreadChannel()
  const page = await open({ width: 390, height: 844 }, true, id)
  await scrollDown(page)
  const { bar, box, list } = await newBar(page, first)
  expect([box.x, box.width, box.height]).toEqual([list.x, list.width, 58])
  expect(await page.locator('.new-bar-read').isVisible()).toBe(false)

  await page.locator('.new-bar-jump').tap()
  await inView(page, first.id)

  await page.context().close()

  // Dismissing: the X marks the channel read and the bar does not come back. The window is
  // unfocused, so reading at the bottom does not mark it read first and only the X can.
  const again = await unreadChannel()
  const next = await open({ width: 390, height: 844 }, true, again.id, { unfocused: true })
  await scrollDown(next)
  await newBar(next, again.first)
  await pageWait(next, 1000)
  expect(await readTo(again.id)).toBe(again.read.id)
  expect(await next.evaluate(() => document.hasFocus())).toBe(false)
  // A click event straight to the X, so the window stays unfocused and nothing else can read.
  await next.getByRole('button', { name: 'Mark as read' }).dispatchEvent('click')
  await gone(next, '.new-bar')
  await expect.poll(() => readTo(again.id), hubPoll).toBe(again.last.id)
  await scrollUp(next)
  await frames(next, 20)
  expect(await next.locator('.new-bar').count()).toBe(0)
  await next.context().close()
})

test.skipIf(!ready)('desktop: the new-messages bar reads "Mark as read" at its right', async () => {
  const { id, first } = await unreadChannel()
  const page = await open({ width: 1584, height: 991 }, false, id)
  await scrollDown(page)
  const { bar, box } = await newBar(page, first)
  expect(box.height).toBe(34)
  expect(await page.locator('.new-bar-close').isVisible()).toBe(false)
  await page.locator('.new-bar-jump').click()
  await inView(page, first.id)
  await page.context().close()

  // Unfocused, as above: only "Mark as read" can read the channel.
  const again = await unreadChannel()
  const next = await open({ width: 1584, height: 991 }, false, again.id, { unfocused: true })
  await scrollDown(next)
  await newBar(next, again.first)
  await pageWait(next, 1000)
  expect(await readTo(again.id)).toBe(again.read.id)
  expect(await next.evaluate(() => document.hasFocus())).toBe(false)
  // A click event straight to the X, so the window stays unfocused and nothing else can read.
  await next.getByRole('button', { name: 'Mark as read' }).dispatchEvent('click')
  await gone(next, '.new-bar')
  await expect.poll(() => readTo(again.id), hubPoll).toBe(again.last.id)
  await next.context().close()
})
