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
let thread = ''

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
  // Each note has a word of its own: the Mentions page folds lines that differ only in a number into one.
  const word = (i: number) => [...String(i).padStart(2, '0')].map((d) => 'ghijklmnop'[Number(d)]).join('')
  for (let i = 0; i < 40; i++) await ch.send(`Note ${i} ${word(i)} <@${hub.options.config.ownerUserId}>\nA second line, so the chat runs several screens.`)
  for (let i = 0; i < 16; i++) {
    const made = await ch.threads.create({ name: `Thread ${i}` })
    await made.send(`In thread ${i}`)
    thread = made.id
  }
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

// Scroll `sel` well down, tap the status bar, and return what it did: where it started, the
// smallest scrollTop reached, the places it passed on the way (scroll events between the start
// and the top), how the app asked for the scroll, whether it was still where it started straight
// after the tap (a jump would already be at the top), and whether every other scroller stayed
// put. It waits on the page's own state: the list at rest before the tap, the scroll's end after.
async function tap(page: Page, sel: string) {
  await page.locator(sel).first().waitFor()
  return page.evaluate(async (sel) => {
    const frame = () => new Promise((r) => requestAnimationFrame(r))
    // Still: nothing on the page scrolls or moves (a screen sliding in, a dialog opening; not the
    // endless ones, such as a typing dot) for two frames running.
    const still = async () => {
      let last = '', same = 0
      for (let i = 0; i < 600 && same < 2; i++) {
        await frame()
        const now = [...document.querySelectorAll('*')].map((o) => o.scrollTop).join()
        const moving = document.getAnimations().some((a) => a.playState === 'running' && a.effect?.getComputedTiming().endTime !== Infinity)
        same = now === last && !moving ? same + 1 : 0
        last = now
      }
    }
    // Scrolled well down, and still there once the page is at rest: a page that finishes loading
    // can put its list back at the top, and then it is scrolled down again.
    let el = document.querySelector(sel)!
    await still()
    for (let i = 0; i < 20; i++) {
      el = document.querySelector(sel)!
      const want = Math.min(el.scrollHeight - el.clientHeight, el.scrollTop + 600)
      el.scrollTop = want
      await still()
      if (el.isConnected && el.scrollTop > 40 && Math.abs(el.scrollTop - want) <= 1) break
    }
    const start = el.scrollTop
    const others = [...document.querySelectorAll('*')].filter((o) => o !== el && o.scrollTop > 0)
    const before = others.map((o) => o.scrollTop)
    const asked: string[] = []
    const scrollTo = el.scrollTo
    el.scrollTo = function (this: Element, ...args: unknown[]) { asked.push(String((args[0] as ScrollToOptions | undefined)?.behavior)); return (scrollTo as (...a: unknown[]) => void).apply(this, args) } as typeof el.scrollTo
    let low = start
    const passed: number[] = []
    const watch = () => { low = Math.min(low, el.scrollTop); if (el.scrollTop < start - 1 && el.scrollTop > 1) passed.push(Math.round(el.scrollTop)) }
    el.addEventListener('scroll', watch)
    const ended = new Promise((r) => el.addEventListener('scrollend', r, { once: true }))
    window.dispatchEvent(new Event('vocorum:status-tap'))
    const atOnce = el.scrollTop
    // The scroll's own end; a list already at rest (a jump, or no scroll at all) has none.
    await Promise.race([ended, new Promise((r) => setTimeout(r, 15_000))])
    await still()
    el.removeEventListener('scroll', watch)
    delete (el as { scrollTo?: unknown }).scrollTo
    return { start, low: Math.round(low), atOnce: Math.round(atOnce), passed, asked, others: others.map((o, i) => o.scrollTop === before[i]) }
  }, sel)
}

// Marks the first scroller under `within` with more than 100px to scroll, once there is one.
const probe = (page: Page, within: string, name: string, wide = 0) => page.waitForFunction(([within, name, wide]) => {
  const el = [...document.querySelectorAll(`${within} *`)].find((e) => e.scrollHeight > e.clientHeight + 100 && /auto|scroll/.test(getComputedStyle(e).overflowY) && e.getBoundingClientRect().width > (wide as number))
  el?.setAttribute('data-probe', name as string)
  return Boolean(el)
}, [within, name, wide] as const, { polling: 'raf' })

// Six screens opened in turn, each at rest, scrolled and tapped: about 9 s on a quiet machine and
// 23 s with a tenth of a processor, so it has a minute.
test.skipIf(!ready)('the chat, the channel list, panels, pages and settings each go to their top, smoothly', async () => {
  const page = await phone()
  const expectTop = async (sel: string, name: string) => {
    const r = await tap(page, sel)
    expect(r.start, `${name} was scrolled down first`).toBeGreaterThan(40)
    expect(r.low, `${name} reached its top`).toBeLessThanOrEqual(1)
    // Smoothly: asked for so, still where it was straight after the tap, then by places in between.
    expect(r.asked, `${name} was asked to glide`).toEqual(['smooth'])
    expect(r.atOnce, `${name} did not jump`).toBe(r.start)
    expect(r.passed.length, `${name} moved smoothly`).toBeGreaterThan(2)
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
  // (Among the options of a thread's page: a channel's shows its own as a tab.)
  await page.evaluate((id) => { location.hash = `#/c/${id}` }, thread)
  await page.locator('.app > .chat .chat-title', { hasText: 'Thread 15' }).waitFor()
  await page.waitForTimeout(500)
  await page.locator('.app > .chat .chat-title').tap()
  await page.getByRole('button', { name: 'More options' }).tap()
  await page.locator('.sheet-item', { hasText: 'Threads' }).tap()
  await page.locator('.threads-panel', { hasText: 'Thread 15' }).waitFor()
  await probe(page, '.threads-panel', 'threads')
  await expectTop('[data-probe="threads"]', 'Threads')
  // Back to the page it was opened from, and to the chat.
  await page.goBack()
  await page.locator('.threads-panel').waitFor({ state: 'detached' })
  await page.goBack()
  await page.locator('.side-panel').waitFor({ state: 'detached' })
  // The channel list: from the thread the arrow leads to the chat it was opened from first.
  await page.locator('.chat-header .menu').tap()
  await page.locator('.app > .chat .chat-title', { hasNotText: 'Thread 15' }).waitFor()
  await page.waitForTimeout(500)
  await page.locator('.chat-header .menu').tap()
  await page.locator('.sidebar.open').waitFor()
  await probe(page, '.sidebar.open', 'list', 200)
  await expectTop('[data-probe="list"]', 'the channel list')
  // The Inbox, many mentions in it: a phone's is Discord's Notifications page, no tabs or grouping.
  await page.locator('.user-panel .inbox-button').tap()
  await page.locator('.inbox-panel .notif', { hasText: 'Note 0 ' }).first().waitFor()
  await expectTop('.inbox-panel .panel-body.notifications', 'Notifications')
  await page.locator('.inbox-panel .panel-back').tap()
  // Settings. Its list is barely taller than this screen (54px to scroll): a glide that short
  // spans a few frames, which a busy machine paints one or two of. In a shorter window it has
  // as far to go as the other lists.
  await page.setViewportSize({ width: 402, height: 560 })
  await page.locator('.sidebar.open').waitFor()
  await page.getByRole('button', { name: 'Settings', exact: true }).tap()
  // His profile sheet is still sliding up a moment: its Settings is tapped once it is at rest.
  await page.locator('.profile-dock button').waitFor()
  await page.waitForFunction(() => !document.getAnimations().some((a) => a.playState === 'running' && a.effect?.getComputedTiming().endTime !== Infinity), null, { polling: 'raf' })
  await page.locator('.profile-dock button').tap()
  await page.locator('.settings-layer .settings-phone-list').waitFor()
  expect(await page.locator('.settings-layer .settings-phone-list').evaluate((el) => el.scrollHeight - el.clientHeight)).toBeGreaterThan(300)
  await expectTop('.settings-layer .settings-phone-list', 'settings')
  await page.context().close()
}, 60_000)

test.skipIf(!ready)('reduced motion: straight to the top', async () => {
  const page = await phone(true)
  await page.locator('.chat .messages').evaluate((el) => (el.scrollTop = el.scrollHeight))
  const r = await tap(page, '.app > .chat .messages')
  expect(r.low).toBeLessThanOrEqual(1)
  expect([r.asked, r.atOnce, r.passed]).toEqual([['auto'], 0, []])
  await page.context().close()
})

// The tap is his, as a finger or a wheel is: at the newest message, a row that grows in the same
// moment (a live job's card taking a line, an image coming in) does not make the list take it for
// the page's layout and keep him at the end.
test.skipIf(!ready)('at the newest message, the tap goes to the top even when a row grows as it lands', async () => {
  const page = await phone(true)
  const list = page.locator('.app > .chat .messages')
  await list.evaluate((el) => (el.scrollTop = el.scrollHeight))
  await page.waitForFunction(() => { const el = document.querySelector('.app > .chat .messages')!; return el.scrollHeight - el.clientHeight - el.scrollTop <= 1 })
  const tops = await list.evaluate(async (el) => {
    const frame = () => new Promise((r) => requestAnimationFrame(r))
    await frame(); await frame()
    // The tap and the row's change come as tasks of their own, as the shell's event and the hub's do.
    await new Promise((r) => setTimeout(r))
    const rows = el.querySelectorAll<HTMLElement>('.message')
    rows[rows.length - 1]!.style.paddingBottom = '120px'
    window.dispatchEvent(new Event('vocorum:status-tap'))
    const seen: number[] = []
    for (let i = 0; i < 20; i++) { await frame(); seen.push(Math.round(el.scrollTop)) }
    return seen
  })
  expect(tops.every((top) => top <= 1), `the list stayed at its top: ${tops.join(' ')}`).toBe(true)
  await page.context().close()
})
