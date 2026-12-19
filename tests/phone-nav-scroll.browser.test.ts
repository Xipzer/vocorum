// Phones, the prototype behind a switch (nav-scroll.ts): the list and the chat side by side in one
// sideways scroller, so a swipe between them is the browser's own scroll. Driven by real touches
// (the browser's input, not events made in the page), which are what scroll it.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { chromium, type Browser, type CDPSession, type Page } from 'playwright-core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { LOGIN, pairedDevice, startTestHub, visit } from './helpers.ts'
import { startDemoBot } from './demo-bot.ts'
import { Hub } from '../src/hub.ts'

const webDir = process.env['VOCORUM_REVIEW_WEB'] ?? path.resolve(import.meta.dirname, '../web/dist')
const cache = path.join(os.homedir(), '.cache/ms-playwright')
const executablePath = process.env['PLAYWRIGHT_CHROMIUM'] ?? (fs.existsSync(cache) ? fs.readdirSync(cache)
  .filter(s => /^chromium-\d+$/.test(s)).sort((a, b) => Number(b.slice(9)) - Number(a.slice(9)))
  .map(s => path.join(cache, s, 'chrome-linux64/chrome')).find(s => fs.existsSync(s)) : undefined)
const ready = Boolean(executablePath && fs.existsSync(path.join(webDir, 'index.html')))

const W = 390
let t: Awaited<ReturnType<typeof startTestHub>>
let hub: Hub
let demo: Awaited<ReturnType<typeof startDemoBot>>
let owner: Awaited<ReturnType<typeof pairedDevice>>
let browser: Browser
let chat = ''
let other = ''

beforeAll(async () => {
  if (!ready) return
  t = await startTestHub()
  await t.hub.stop()
  hub = new Hub({ paths: t.paths, config: t.config, port: 0, webDir })
  await hub.start()
  demo = await startDemoBot(hub)
  owner = await pairedDevice(hub, 'nav-scroll')
  const ch = await demo.kimaki.guild.channels.create({ name: 'swipes', parent: demo.kimaki.parentId })
  for (let i = 0; i < 30; i++) await ch.send(`Note ${i}\nA second line, so the chat fills the screen and scrolls.`)
  await ch.send('```\n' + 'const wide = ' + 'x'.repeat(240) + '\n```')
  await ch.send('The last note, a plain place to start a swipe.')
  chat = ch.id
  const ch2 = await demo.kimaki.guild.channels.create({ name: 'second', parent: demo.kimaki.parentId })
  await ch2.send('The second chat.')
  other = ch2.id
  // Desktop Chrome's own Back on a sideways overscroll is not a phone's (nor in the iPhone app).
  browser = await chromium.launch({ executablePath, args: ['--disable-features=OverscrollHistoryNavigation'] })
}, 90_000)

afterAll(async () => {
  if (!ready) return
  await browser?.close()
  await demo?.stop()
  await hub?.stop()
  fs.rmSync(t.paths.root, { recursive: true, force: true })
})

async function phone({ on = true, reduced = false } = {}) {
  const ctx = await browser.newContext({ viewport: { width: W, height: 844 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true, colorScheme: 'dark', reducedMotion: reduced ? 'reduce' : 'no-preference', extraHTTPHeaders: { 'tailscale-user-login': LOGIN }, serviceWorkers: 'block' })
  const cookie = owner.cookie!, split = cookie.indexOf('=')
  await ctx.addCookies([{ name: cookie.slice(0, split), value: cookie.slice(split + 1), url: owner.origin.replace('http:', 'https:') + '/', secure: true, httpOnly: true }])
  if (on) await ctx.addInitScript(() => localStorage.setItem('vocorum.nav-scroll', '1'))
  const page = await ctx.newPage()
  page.setDefaultTimeout(10_000)
  await visit(page, `${owner.origin}/#/c/${chat}`)
  await page.locator('.message', { hasText: 'The last note' }).waitFor()
  const last = (await page.locator('.message', { hasText: 'The last note' }).boundingBox())!
  Y = Math.round(last.y + last.height / 2)
  const cdp = await ctx.newCDPSession(page)
  return { page, cdp }
}

// A finger through the browser's own input, so it scrolls as a finger does.
function finger(page: Page, cdp: CDPSession) {
  const send = (type: 'touchStart' | 'touchMove' | 'touchEnd', x?: number, y?: number) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: x === undefined ? [] : [{ x, y: y! }] })
  let at: [number, number] = [0, 0]
  return {
    async down(p: [number, number]) { at = p; await send('touchStart', ...p) },
    async to(p: [number, number], { steps = 16, ms = 320 } = {}) {
      const [x0, y0] = at
      for (let i = 1; i <= steps; i++) {
        await page.waitForTimeout(ms / steps)
        await send('touchMove', x0 + ((p[0] - x0) * i) / steps, y0 + ((p[1] - y0) * i) / steps)
      }
      at = p
    },
    up: () => send('touchEnd'),
  }
}
async function swipe(page: Page, cdp: CDPSession, from: [number, number], to: [number, number], pace?: { steps?: number; ms?: number }) {
  const f = finger(page, cdp)
  await f.down(from)
  await f.to(to, pace)
  await f.up()
}
type State = { left: number; listed: boolean; list: number; chat: number; dim: number; held: boolean; slides: number }
const state = (page: Page) => page.evaluate((): State => {
  const app = document.querySelector<HTMLElement>('.app')!
  const list = document.querySelector('.sidebar')!
  return {
    left: Math.round(app.scrollLeft),
    listed: list.classList.contains('open'),
    // Where what is in the list is (the list's own box is where the scroller snaps; its contents drift).
    list: Math.round(list.firstElementChild!.getBoundingClientRect().x),
    chat: Math.round(document.querySelector('.app > .chat')!.getBoundingClientRect().x),
    dim: Math.round(Number(getComputedStyle(list, '::after').opacity) * 100) / 100,
    held: document.documentElement.hasAttribute('data-nav-held'),
    // Script-run slides of the list or the chat (the old way): none with the scroller.
    slides: document.getAnimations().filter((a) => !(a instanceof CSSAnimation) && Boolean((a.effect as KeyframeEffect | null)?.target?.matches('.sidebar, .app > .chat'))).length,
  }
})
// At rest: the scroller has not moved for a few frames.
const still = (page: Page) => page.evaluate(() => new Promise<void>((done) => {
  const app = document.querySelector<HTMLElement>('.app')!
  let last = -1, quiet = 0
  const tick = () => { quiet = app.scrollLeft === last ? quiet + 1 : 0; last = app.scrollLeft; if (quiet >= 6) done(); else requestAnimationFrame(tick) }
  requestAnimationFrame(tick)
}))
// Where a swipe starts: on a plain message, not on code (phone()).
let Y = 500

test.skipIf(!ready)('a swipe right on the chat is the scroller\'s own: the list drifts in from 30% and brightens with it, and comes to rest open', async () => {
  const { page, cdp } = await phone()
  expect(await page.evaluate(() => document.documentElement.hasAttribute('data-nav-scroll'))).toBe(true)
  // At rest on the chat: the scroller at its end, the list off screen to the left as without it.
  expect(await state(page)).toMatchObject({ left: W, listed: false, list: -W, chat: 0, dim: 0.45 })
  const f = finger(page, cdp)
  await f.down([60, Y])
  await f.to([60 + W / 2, Y])
  // Mid-swipe: the chat has gone with the finger, the list is where a tap's slide puts it.
  const mid = await state(page)
  expect(mid.chat).toBeGreaterThan(W / 4)
  expect(Math.abs(mid.chat - (W - mid.left))).toBeLessThanOrEqual(1)
  expect(Math.abs(mid.list - Math.round(-0.3 * mid.left))).toBeLessThanOrEqual(1)
  expect(Math.abs(mid.dim - Math.round(45 * mid.left / W) / 100)).toBeLessThanOrEqual(0.02)
  expect(mid.slides).toBe(0)
  // On past half-way before letting go, so where it rests is decided by where it is, not by how
  // fast a loaded machine let the finger move (the scroller trails a slow finger).
  await f.to([60 + W * 0.8, Y], { steps: 8, ms: 160 })
  await f.up()
  await still(page)
  await page.locator('.sidebar.open').waitFor()
  expect(await state(page)).toMatchObject({ left: 0, listed: true, list: 0, chat: W, dim: 0, slides: 0 })
  await page.context().close()
})

test.skipIf(!ready)('on the list a swipe left brings the chat back; a short slow one, held still before letting go, springs back', async () => {
  const { page, cdp } = await phone()
  await page.locator('.chat-header .menu').tap()
  await page.locator('.sidebar.open').waitFor()
  await still(page)
  const f = finger(page, cdp)
  await f.down([300, 600])
  await f.to([240, 600], { steps: 8, ms: 240 })
  await page.waitForTimeout(300)
  await f.up()
  await page.waitForTimeout(150)
  await still(page)
  expect(await state(page)).toMatchObject({ left: 0, listed: true })
  await swipe(page, cdp, [320, 600], [40, 600])
  await page.waitForFunction(() => !document.querySelector('.sidebar.open'))
  await still(page)
  expect(await state(page)).toMatchObject({ left: W, listed: false, chat: 0 })
  await page.context().close()
})

test.skipIf(!ready)('a mostly-vertical drag scrolls the messages, not the scroller; a sideways one on code scrolls the code', async () => {
  const { page, cdp } = await phone()
  const top = () => page.evaluate(() => Math.round(document.querySelector('.messages')!.scrollTop))
  const before = await top()
  await swipe(page, cdp, [200, 300], [240, 650])
  await still(page)
  expect(await top()).toBeLessThan(before - 100)
  expect(await state(page)).toMatchObject({ left: W, listed: false })
  // The code block, brought on screen: a sideways drag on it scrolls it and never the scroller.
  await page.locator('.codeblock pre').first().evaluate((el) => el.scrollIntoView({ block: 'center', inline: 'nearest' }))
  await page.evaluate(() => { document.querySelector('.app')!.scrollLeft = 99999 })
  await still(page)
  const code = (await page.locator('.codeblock pre').first().boundingBox())!
  const y = code.y + code.height / 2
  await swipe(page, cdp, [code.x + code.width - 20, y], [code.x + 20, y])
  await swipe(page, cdp, [code.x + 20, y], [code.x + code.width - 20, y])
  await page.waitForTimeout(300)
  await still(page)
  expect(await state(page)).toMatchObject({ left: W, listed: false })
  await page.context().close()
})

test.skipIf(!ready)('Back and a row glide the scroller to the list and to the chat, with no script slide', async () => {
  const { page } = await phone()
  await page.locator('.chat-header .menu').tap()
  await page.waitForTimeout(60)
  const mid = await state(page)
  expect(mid.left).toBeGreaterThan(0)
  expect(mid.left).toBeLessThan(W)
  expect(mid.slides).toBe(0)
  await page.locator('.sidebar.open').waitFor()
  await still(page)
  expect(await state(page)).toMatchObject({ left: 0, listed: true, list: 0 })
  await page.locator('.sidebar .channel', { hasText: 'second' }).first().tap()
  await page.waitForFunction(() => !document.querySelector('.sidebar.open'))
  await still(page)
  expect(await state(page)).toMatchObject({ left: W, listed: false, chat: 0, dim: 0.45 })
  await page.locator('.message', { hasText: 'The second chat' }).waitFor()
  await page.context().close()
})

test.skipIf(!ready)('with a chat on the stack the scroller is held, and a swipe back goes to the chat before, then the list', async () => {
  const { page, cdp } = await phone()
  await page.evaluate((to) => { location.hash = to }, `#/c/${other}`)
  await page.locator('.message', { hasText: 'The second chat' }).waitFor()
  await page.waitForTimeout(500)
  expect(await state(page)).toMatchObject({ held: true, left: W, listed: false })
  await swipe(page, cdp, [40, Y], [330, Y])
  await page.waitForFunction((to) => location.hash === to, `#/c/${chat}`)
  await page.locator('.message', { hasText: 'The last note' }).waitFor()
  await page.waitForTimeout(500)
  expect(await state(page)).toMatchObject({ held: false, left: W, listed: false })
  await swipe(page, cdp, [40, Y], [330, Y])
  await page.locator('.sidebar.open').waitFor()
  await still(page)
  expect(await state(page)).toMatchObject({ left: 0, listed: true })
  await page.context().close()
})

// Xipz, 19 Dec: no swipe to the member list (Members only from the header); on a message a swipe
// left is its reply (swipe-reply.browser.test.ts).
test.skipIf(!ready)('a swipe left on the chat pulls no member list in, and the scroller stays on the chat', async () => {
  const { page, cdp } = await phone()
  await swipe(page, cdp, [330, Y], [40, Y])
  await page.waitForTimeout(500)
  expect(await page.locator('.app > .members-panel').count()).toBe(0)
  expect(await state(page)).toMatchObject({ left: W, listed: false })
  await page.context().close()
})

test.skipIf(!ready)('without the switch, or with reduced motion, there is no scroller', async () => {
  for (const opts of [{ on: false }, { on: true, reduced: true }]) {
    const { page } = await phone(opts)
    expect(await page.evaluate(() => [document.documentElement.hasAttribute('data-nav-scroll'), getComputedStyle(document.querySelector('.app')!).overflowX])).toEqual([false, 'visible'])
    await page.context().close()
  }
})
